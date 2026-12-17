"use server";

import { auth } from "@/auth";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { getFlightPlanExtraFieldsFromNotes, setFlightPlanExtraFieldsInNotes, setVisibleFlightPlanNotes } from "@/lib/flightPlanGameCallsign";
import { ATC_FREQUENCIES } from "@/lib/atcFrequencies";
import { revalidatePath } from "next/cache";

const ACTIVE_STATUSES = ["PENDING", "APPROVED", "ACTIVE"];
const FLIGHT_RULES = ["IFR", "VFR", "YFR", "ZFR"];
const SECTOR_STATUSES = ["STUP", "PUSH", "TAXI_DEP", "DEP", "APP", "ARR", "TAXI_IN", "PARKED"];
const ATC_POSITION_CODES = new Set([...Object.keys(ATC_FREQUENCIES), "PF24_CTR"].map((position) => position.toUpperCase()));

type StripPatch = {
  callsign: string;
  aircraft_type: string;
  flight_rules: string;
  departure_icao: string;
  arrival_icao: string;
  route: string;
  flight_level: string;
  transponder: string;
  remarks: string;
  assigned_runway: string;
  cleared_route: string;
  cleared_level: string;
  squawk: string;
  strip_notes: string;
  sector_status: string;
  alternate?: string;
  cruise_speed?: string;
  assigned_speed?: string;
};

async function requireAtc() {
  const session = await auth();
  if (!session?.user?.permissions?.canAccessATC) throw new Error("Solo ATC puede operar las flight strips.");
  return {
    controllerName: session.user.name?.trim() || session.user.email?.trim() || "ATC",
  };
}

export async function loadFlightStripData() {
  const { controllerName } = await requireAtc();
  const db = getSupabaseAdmin();
  const [plansResult, sessionsResult, notificationsResult] = await Promise.all([
    db.from("flight_plans").select("*").neq("status", "FINISHED").order("created_at", { ascending: false }),
    db.from("atc_sessions").select("id,position,controller_name,started_at,is_active").eq("is_active", true).order("started_at", { ascending: true }),
    db.from("flight_strip_notifications").select("*").is("read_at", null).order("created_at", { ascending: false }).limit(100),
  ]);
  if (plansResult.error) throw new Error("No se pudieron cargar los planes de vuelo.");
  const sessions = sessionsResult.data ?? [];
  const positions = Array.from(new Set(sessions.map((item) => String(item.position ?? "").trim().toUpperCase()).filter(Boolean)));
  const notifications = (notificationsResult.data ?? []).filter((item) =>
    String(item.target_controller ?? "").trim().toLowerCase() === controllerName.trim().toLowerCase(),
  );
  const { data: transfers } = await db.from("flight_strip_transfers").select("*").order("transferred_at", { ascending: false }).limit(250);
  return { plans: plansResult.data ?? [], positions: sessions, notifications, transfers: transfers ?? [], controllerName };
}

export async function connectFlightStripPosition(rawPosition: string) {
  const { controllerName } = await requireAtc();
  const position = rawPosition.trim().toUpperCase();
  if (!ATC_POSITION_CODES.has(position)) return { ok: false, error: "Selecciona una posición ATC disponible en PF24." };

  const db = getSupabaseAdmin();
  const { data: sessionId, error } = await db.rpc("connect_flight_strip_position", {
    p_controller_name: controllerName,
    p_position_code: position,
    p_started_at: new Date().toISOString(),
  });
  if (error) return { ok: false, error: "No se pudo conectar a la posición. Inténtalo de nuevo." };
  if (!sessionId) return { ok: false, error: "Esa posición ya está ocupada por otro controlador." };

  const { data: session, error: sessionError } = await db
    .from("atc_sessions")
    .select("id,position,controller_name,started_at,is_active")
    .eq("id", sessionId)
    .single();
  if (sessionError || !session) return { ok: false, error: "La conexión se creó, pero no se pudo actualizar el panel." };

  revalidatePath("/flight-strips");
  return { ok: true, session };
}

export async function disconnectFlightStripPosition() {
  const { controllerName } = await requireAtc();
  const { error } = await getSupabaseAdmin()
    .from("atc_sessions")
    .update({ is_active: false, ended_at: new Date().toISOString() })
    .eq("controller_name", controllerName)
    .eq("is_active", true);
  if (error) return { ok: false, error: "No se pudo desconectar la posición." };
  revalidatePath("/flight-strips");
  return { ok: true };
}

export async function updateFlightPlanStrip(id: string, patch: StripPatch, changed?: (keyof StripPatch)[]) {
  const { controllerName } = await requireAtc();
  const callsign = patch.callsign.trim().toUpperCase();
  const aircraft = patch.aircraft_type.trim().toUpperCase();
  const rules = patch.flight_rules.trim().toUpperCase();
  const departure = patch.departure_icao.trim().toUpperCase();
  const arrival = patch.arrival_icao.trim().toUpperCase();
  const route = patch.route.trim().toUpperCase().replace(/\s+/g, " ");
  const level = patch.flight_level.trim().toUpperCase();
  const transponder = patch.transponder.trim();
  const sectorStatus = patch.sector_status.trim().toUpperCase();
  const alternate = patch.alternate?.trim().toUpperCase();
  const cruiseSpeed = patch.cruise_speed?.trim();
  const assignedSpeed = patch.assigned_speed?.trim();

  if (!/^[A-Z0-9-]{2,12}$/.test(callsign)) return { ok: false, error: "Callsign inválido." };
  if (!/^[A-Z0-9]{2,8}$/.test(aircraft)) return { ok: false, error: "Tipo de aeronave inválido." };
  if (!FLIGHT_RULES.includes(rules)) return { ok: false, error: "Reglas de vuelo inválidas." };
  if (!/^[A-Z0-9]{4}$/.test(departure) || !/^[A-Z0-9]{4}$/.test(arrival) || departure === arrival) return { ok: false, error: "Revisa los aeropuertos de salida y llegada." };
  if (route.length < 2 || route.length > 500) return { ok: false, error: "La ruta debe tener entre 2 y 500 caracteres." };
  if (!/^\d{1,3}$/.test(level.replace(/^FL/i, ""))) return { ok: false, error: "El nivel debe usar un nivel de vuelo válido." };
  if (!/^[0-7]{4}$/.test(transponder)) return { ok: false, error: "El transponder debe tener cuatro dígitos entre 0 y 7." };
  if (sectorStatus && !SECTOR_STATUSES.includes(sectorStatus)) return { ok: false, error: "Estado operativo inválido." };
  if (alternate && !/^[A-Z0-9]{4}$/.test(alternate)) return { ok: false, error: "El alterno debe ser un ICAO de cuatro caracteres." };
  if (cruiseSpeed && !/^\d{1,3}$/.test(cruiseSpeed)) return { ok: false, error: "La velocidad de crucero debe estar entre 0 y 999." };
  if (assignedSpeed && !/^\d{1,3}$/.test(assignedSpeed)) return { ok: false, error: "La velocidad asignada debe estar entre 0 y 999." };

  const db = getSupabaseAdmin();
  const { data: existing, error: lookupError } = await db.from("flight_plans").select("id,notes,status").eq("id", id).maybeSingle();
  if (lookupError || !existing || !ACTIVE_STATUSES.includes(String(existing.status).toUpperCase())) return { ok: false, error: "El plan ya no está activo." };
  const { data: duplicate } = await db.from("flight_plans").select("id").eq("callsign", callsign).neq("id", id).neq("status", "FINISHED").maybeSingle();
  if (duplicate) return { ok: false, error: "Ese callsign ya pertenece a otro vuelo activo." };

  const visibleNotes = setVisibleFlightPlanNotes(existing.notes, patch.remarks);
  const notes = setFlightPlanExtraFieldsInNotes(visibleNotes, {
    ...getFlightPlanExtraFieldsFromNotes(existing.notes),
    ...(patch.alternate === undefined ? {} : { alternate: alternate ?? "" }),
    ...(patch.cruise_speed === undefined ? {} : { cruiseSpeed: cruiseSpeed ?? "" }),
    ...(patch.assigned_speed === undefined ? {} : { assignedSpeed: assignedSpeed ?? "" }),
  });
  const values = {
    callsign,
    aircraft_type: aircraft,
    flight_rules: rules,
    departure_icao: departure,
    arrival_icao: arrival,
    route,
    flight_level: level.replace(/^FL/i, ""),
    transponder,
    notes,
    assigned_runway: patch.assigned_runway.trim().toUpperCase() || null,
    cleared_route: patch.cleared_route.trim().toUpperCase() || route,
    cleared_level: patch.cleared_level.trim().toUpperCase().replace(/^FL/i, "") || level.replace(/^FL/i, ""),
    squawk: patch.squawk.trim() || transponder,
    strip_notes: patch.strip_notes.trim() || null,
    sector_status: sectorStatus || "STUP",
  };
  const fields = Object.fromEntries(Object.entries(values).filter(([key]) =>
    !changed || (key === "notes"
      ? changed.some((field) => ["remarks", "alternate", "cruise_speed", "assigned_speed"].includes(field))
      : changed.includes(key as keyof StripPatch))
  ));
  const { data: saved, error } = await db.from("flight_plans").update({
    ...fields,
    strip_updated_by: controllerName,
    strip_updated_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("id", id).in("status", ACTIVE_STATUSES).select("id").maybeSingle();
  if (error || !saved) return { ok: false, error: "No se pudieron guardar los cambios del plan." };
  revalidatePath("/flight-strips");
  revalidatePath("/scope");
  revalidatePath("/pfpilot");
  return { ok: true, fields };
}

export async function transferFlightStrip(id: string, toPosition: string) {
  const { controllerName } = await requireAtc();
  const target = toPosition.trim().toUpperCase();
  if (!ATC_POSITION_CODES.has(target)) return { ok: false, error: "Selecciona una posición ATC válida." };
  const { data, error } = await getSupabaseAdmin().rpc("transfer_flight_strip", {
    p_flight_plan_id: id,
    p_to_position_code: target,
    p_transferred_by: controllerName,
    p_note: null,
  });
  if (error || data !== true) return { ok: false, error: "La posición ya no está activa o el plan ya no está disponible." };
  revalidatePath("/flight-strips");
  revalidatePath("/scope");
  return { ok: true };
}

export async function markFlightStripNotificationRead(id: string) {
  const { controllerName } = await requireAtc();
  const db = getSupabaseAdmin();
  const { data: sessions } = await db.from("atc_sessions").select("position").eq("controller_name", controllerName).eq("is_active", true);
  const positions = (sessions ?? []).map((row) => String(row.position ?? "").toUpperCase());
  const { data: notification } = await db.from("flight_strip_notifications").select("id,target_controller,target_position").eq("id", id).maybeSingle();
  if (!notification || (notification.target_controller !== controllerName && !positions.includes(String(notification.target_position ?? "").toUpperCase()))) {
    return { ok: false };
  }
  await db.from("flight_strip_notifications").update({ read_at: new Date().toISOString() }).eq("id", id);
  revalidatePath("/flight-strips");
  return { ok: true };
}
