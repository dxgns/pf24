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

type AtcRating = "NONE" | "S0" | "S1" | "S2" | "S3" | "C1" | "C3" | "CI";
const FACILITIES_BY_RATING: Record<AtcRating, string[]> = {
  NONE: [], S0: [], S1: ["DEL", "GND"], S2: ["DEL", "GND", "TWR"],
  S3: ["DEL", "GND", "TWR", "APP"], C1: ["DEL", "GND", "TWR", "APP", "CTR"],
  C3: ["DEL", "GND", "TWR", "APP", "CTR"], CI: ["DEL", "GND", "TWR", "APP", "CTR"],
};
function getAtcRating(roles: string[]): AtcRating {
  const rankRoles: Array<[string, AtcRating]> = [
    ["1427450636508725449", "CI"], ["1427450635619532902", "C3"],
    ["1427450635015557162", "C1"], ["1427450633841283092", "S3"],
    ["1427450633132441720", "S2"], ["1427450625863716978", "S1"],
    ["1428403440266117160", "S0"],
  ];
  return rankRoles.find(([role]) => roles.includes(role))?.[1] ?? "NONE";
}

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
  wp?: string;
};

async function requireAtc() {
  const session = await auth();
  if (!session?.user?.permissions?.canAccessATC) throw new Error("Solo ATC puede operar las flight strips.");
  const roles = session.user.discordRoles ?? [];
  return {
    controllerName: session.user.name?.trim() || session.user.email?.trim() || "ATC",
    rating: getAtcRating(roles),
    roles,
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
  const { rating } = await requireAtc();
  return { plans: plansResult.data ?? [], positions: sessions, notifications, transfers: transfers ?? [], controllerName, controllerRating: rating };
}

export async function connectFlightStripPosition(rawPosition: string, rawFacility: string) {
  const { controllerName, rating } = await requireAtc();
  const position = rawPosition.trim().toUpperCase();
  if (!ATC_POSITION_CODES.has(position)) return { ok: false, error: "Selecciona una posición ATC disponible en PF24." };
  const facility = rawFacility.trim().toUpperCase();
  if (!FACILITIES_BY_RATING[rating].includes(facility) || !position.endsWith("_" + facility)) {
    return { ok: false, error: "Tu rating de Discord no autoriza esa dependencia." };
  }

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
  const allowed = new Set<keyof StripPatch>([
    "flight_rules", "flight_level", "alternate", "sector_status", "route",
    "squawk", "strip_notes", "cleared_level", "assigned_speed", "wp",
  ]);
  const requested = Array.from(new Set(changed ?? []));
  if (!requested.length || requested.some((key) => !allowed.has(key))) {
    return { ok: false, error: "Solo se permiten los campos operativos autorizados." };
  }

  const db = getSupabaseAdmin();
  const { data: existing, error: lookupError } = await db
    .from("flight_plans")
    .select("id,notes,status,squawk,transponder")
    .eq("id", id)
    .maybeSingle();
  if (lookupError || !existing || !ACTIVE_STATUSES.includes(String(existing.status).toUpperCase())) {
    return { ok: false, error: "El plan ya no está activo." };
  }

  const values: Record<string, unknown> = {};
  let notes = existing.notes as string | null;
  if (requested.includes("flight_rules")) {
    const value = patch.flight_rules.trim().toUpperCase();
    if (!FLIGHT_RULES.includes(value)) return { ok: false, error: "Reglas de vuelo inválidas." };
    values.flight_rules = value;
  }
  if (requested.includes("route")) {
    const value = patch.route.trim().toUpperCase().slice(0, 160);
    if (!value) return { ok: false, error: "La ruta no puede quedar vacía." };
    values.route = value;
  }
  if (requested.includes("flight_level")) {
    const value = patch.flight_level.trim().toUpperCase().replace(/^FL/i, "");
    if (value && !/^\d{1,3}$/.test(value)) return { ok: false, error: "Ingresa un nivel de vuelo válido." };
    values.flight_level = value ? value.padStart(3, "0") : "";
  }
  if (requested.includes("alternate")) {
    const value = (patch.alternate ?? "").trim().toUpperCase();
    if (value && !/^[A-Z0-9]{4}$/.test(value)) return { ok: false, error: "El alterno debe ser un ICAO de cuatro caracteres." };
    const extras = getFlightPlanExtraFieldsFromNotes(notes);
    notes = setFlightPlanExtraFieldsInNotes(notes, { ...extras, alternate: value });
    values.notes = notes;
  }
  if (requested.includes("sector_status")) {
    const value = patch.sector_status.trim().toUpperCase();
    if (value && !SECTOR_STATUSES.includes(value)) return { ok: false, error: "Estado operativo inválido." };
    // The database and Scope logic require a valid operational state; blank is a UI-only representation of the initial STUP state.
    values.sector_status = value || "STUP";
  }
  if (requested.includes("squawk")) {
    const value = patch.squawk.trim();
    if (value && !/^[0-7]{4}$/.test(value)) return { ok: false, error: "El SSR debe contener cuatro dígitos entre 0 y 7." };
    values.squawk = value || null;
  }
  if (requested.includes("strip_notes")) {
    const value = patch.strip_notes.trim().toUpperCase().slice(0, 120);
    values.strip_notes = value || null;
  }
  if (requested.includes("cleared_level")) {
    const value = patch.cleared_level.trim().toUpperCase().replace(/^FL/i, "");
    const allowedLevels = ["005","010","015","020","025","030","035","040","045","050","060","070","080","090","100","110","120","130","140","150","160","170","180","190","200"];
    if (value && !allowedLevels.includes(value.padStart(3, "0"))) return { ok: false, error: "Selecciona un nivel ALT permitido." };
    values.cleared_level = value ? value.padStart(3, "0") : null;
  }
  if (requested.includes("wp")) {
    const value = (patch.wp ?? "").trim().toUpperCase().slice(0, 30);
    const extras = getFlightPlanExtraFieldsFromNotes(notes);
    notes = setFlightPlanExtraFieldsInNotes(notes, { ...extras, wp: value });
    values.notes = notes;
  }
  if (requested.includes("assigned_speed")) {
    const value = (patch.assigned_speed ?? "").trim();
    const allowedSpeeds = ["50","55","60","65","70","75","80","85","90","95","100","110","120","130","140","150","160","170","180","190","200","210","220","230","240","250"];
    if (value && !allowedSpeeds.includes(value)) return { ok: false, error: "Selecciona una velocidad SPD permitida." };
    const extras = getFlightPlanExtraFieldsFromNotes(notes);
    notes = setFlightPlanExtraFieldsInNotes(notes, { ...extras, assignedSpeed: value });
    values.notes = notes;
  }

  if (!Object.keys(values).length) return { ok: false, error: "No hay cambios para guardar." };
  const now = new Date().toISOString();
  const { data: saved, error } = await db.from("flight_plans").update({
    ...values,
    strip_updated_by: controllerName,
    strip_updated_at: now,
    updated_at: now,
  }).eq("id", id).in("status", ACTIVE_STATUSES).select("id").maybeSingle();
  if (error || !saved) return { ok: false, error: "No se pudieron guardar los cambios del strip." };

  revalidatePath("/flight-strips");
  revalidatePath("/scope");
  revalidatePath("/pfpilot");
  return { ok: true, fields: values };
}

export async function resetFlightStripAssignments(id: string) {
  const { controllerName } = await requireAtc();
  const db = getSupabaseAdmin();
  const { data: existing, error: lookupError } = await db
    .from("flight_plans").select("id,notes,status,route,cleared_route,flight_level").eq("id", id).maybeSingle();
  if (lookupError || !existing || !ACTIVE_STATUSES.includes(String(existing.status).toUpperCase())) {
    return { ok: false, error: "El plan ya no está activo." };
  }

  // Reset controller-entered strip clearances while preserving the assigned SSR (ASSR).
  // Filed flight-plan data such as route, flight rules and filed flight level remains intact.
  const extras = getFlightPlanExtraFieldsFromNotes(existing.notes);
  const notes = setFlightPlanExtraFieldsInNotes(existing.notes, { ...extras, alternate: "", assignedSpeed: "", wp: "" });
  const restoredRoute = String(existing.cleared_route ?? existing.route ?? "").trim();
  const restoredLevel = String(existing.flight_level ?? "").trim().toUpperCase().replace(/^FL/i, "");
  const now = new Date().toISOString();
  const { error } = await db.from("flight_plans").update({
    route: restoredRoute,
    strip_notes: null,
    cleared_level: restoredLevel ? restoredLevel.padStart(3, "0") : null,
    sector_status: "STUP",
    notes,
    strip_updated_by: controllerName,
    strip_updated_at: now,
    updated_at: now,
  }).eq("id", id).in("status", ACTIVE_STATUSES);
  if (error) return { ok: false, error: "No se pudo reiniciar la strip." };
  revalidatePath("/flight-strips");
  revalidatePath("/scope");
  revalidatePath("/pfpilot");
  return { ok: true, fields: { route: restoredRoute, strip_notes: null, cleared_level: restoredLevel ? restoredLevel.padStart(3, "0") : null, sector_status: "STUP", notes } };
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
