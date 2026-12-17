"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { connectFlightStripPosition, disconnectFlightStripPosition, loadFlightStripData, markFlightStripNotificationRead, transferFlightStrip, updateFlightPlanStrip } from "@/app/actions/flightStrips";
import { supabase } from "@/lib/supabase";
import { ATC_FREQUENCIES } from "@/lib/atcFrequencies";
import { getVisibleFlightPlanNotes } from "@/lib/flightPlanGameCallsign";

type Plan = {
  id: string;
  callsign: string;
  aircraft_type: string;
  flight_rules: string;
  departure_icao: string;
  arrival_icao: string;
  route: string;
  flight_level: string;
  transponder: string;
  status: string;
  sector_status: string;
  notes: string | null;
  assumed_by: string | null;
  created_by: string | null;
  assigned_runway?: string | null;
  cleared_route?: string | null;
  cleared_level?: string | null;
  squawk?: string | null;
  strip_notes?: string | null;
  control_position_code?: string | null;
  updated_at?: string | null;
};
type Position = { id: string; position: string; controller_name: string; started_at: string };
type Notice = { id: string; event_type: string; target_position: string | null; payload: Record<string, string>; created_at: string };
type Transfer = { flight_plan_id: string; from_position_code: string | null; to_position_code: string; transferred_by: string; received_by: string | null; transferred_at: string };
type EditValues = {
  callsign: string; aircraft_type: string; flight_rules: string; departure_icao: string; arrival_icao: string;
  route: string; flight_level: string; transponder: string; remarks: string; assigned_runway: string;
  cleared_route: string; cleared_level: string; squawk: string; strip_notes: string; sector_status: string;
};

const statusLabel: Record<string, string> = {
  STUP: "STAND / START", PUSH: "PUSHBACK", TAXI_DEP: "TAXI DEP", DEP: "DEPARTURE",
  APP: "APPROACH", ARR: "ARRIVAL", TAXI_IN: "TAXI IN", PARKED: "PARKED",
};
const ATC_POSITION_OPTIONS = Object.entries({ ...ATC_FREQUENCIES, PF24_CTR: "---.---" }).sort(([left], [right]) => left.localeCompare(right));

const makeDraft = (plan: Plan): EditValues => ({
  callsign: plan.callsign ?? "", aircraft_type: plan.aircraft_type ?? "", flight_rules: plan.flight_rules ?? "IFR",
  departure_icao: plan.departure_icao ?? "", arrival_icao: plan.arrival_icao ?? "", route: plan.route ?? "",
  flight_level: plan.flight_level ?? "", transponder: plan.transponder ?? "", remarks: getVisibleFlightPlanNotes(plan.notes),
  assigned_runway: plan.assigned_runway ?? "", cleared_route: plan.cleared_route ?? plan.route ?? "",
  cleared_level: plan.cleared_level ?? plan.flight_level ?? "", squawk: plan.squawk ?? plan.transponder ?? "",
  strip_notes: plan.strip_notes ?? "", sector_status: plan.sector_status || "STUP",
});

export default function FlightStripsPanel({ initialData }: { initialData: { plans: Plan[]; positions: Position[]; notifications: Notice[]; transfers: Transfer[]; controllerName: string } }) {
  const [plans, setPlans] = useState(initialData.plans);
  const [positions, setPositions] = useState(initialData.positions);
  const [notifications, setNotifications] = useState(initialData.notifications);
  const [transfers, setTransfers] = useState(initialData.transfers);
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState<EditValues | null>(null);
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const [selectedPosition, setSelectedPosition] = useState("");
  const [realtimeConnected, setRealtimeConnected] = useState(false);

  useEffect(() => {
    let alive = true;
    let refreshTimer: number | undefined;
    let refreshInProgress = false;
    const poll = async () => {
      if (!alive || document.hidden || refreshInProgress) return;
      refreshInProgress = true;
      try {
        const next = await loadFlightStripData();
        if (!alive) return;
        setPlans(next.plans as Plan[]);
        setPositions(next.positions as Position[]);
        setNotifications(next.notifications as Notice[]);
        setTransfers(next.transfers as Transfer[]);
      } catch (error) {
        console.error("Flight strips refresh failed:", error);
      } finally {
        refreshInProgress = false;
      }
    };
    const scheduleRefresh = () => {
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        void poll();
      }, 100);
    };
    const channel = supabase
      .channel("flight-strips-live-v1")
      .on("postgres_changes", { event: "*", schema: "public", table: "flight_plans" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "atc_sessions" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "flight_strip_transfers" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "flight_strip_notifications" }, scheduleRefresh)
      .subscribe((status) => {
        if (!alive) return;
        const isConnected = status === "SUBSCRIBED";
        setRealtimeConnected(isConnected);
        if (isConnected) void poll();
      });
    const timer = window.setInterval(() => { if (!document.hidden) void poll(); }, 15000);
    const onFocus = () => void poll();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.clearTimeout(refreshTimer);
      window.removeEventListener("focus", onFocus);
      void supabase.removeChannel(channel);
    };
  }, []);

  const controllerKey = initialData.controllerName.trim().toLowerCase();
  const connectedPosition = [...positions].reverse().find((session) =>
    session.controller_name.trim().toLowerCase() === controllerKey
  )?.position ?? "";

  const filtered = useMemo(() => plans.filter((plan) => {
    const positionMatch = filter === "ALL" || (filter === "UNASSIGNED" ? !plan.control_position_code : plan.control_position_code === filter);
    const textMatch = `${plan.callsign} ${plan.departure_icao} ${plan.arrival_icao}`.toLowerCase().includes(search.toLowerCase());
    return positionMatch && textMatch;
  }), [plans, filter, search]);
  const activeCount = plans.filter((plan) => ["APPROVED", "ACTIVE"].includes(String(plan.status).toUpperCase())).length;
  const pendingCount = plans.filter((plan) => String(plan.status).toUpperCase() === "PENDING").length;
  const emergencyCount = plans.filter((plan) => ["7500", "7600", "7700"].includes(plan.transponder)).length;
  const update = (key: keyof EditValues, value: string) => setDraft((current) => current ? { ...current, [key]: value } : current);
  const edit = (plan: Plan) => { setEditId(plan.id); setDraft(makeDraft(plan)); setMessage(""); };
  const cancel = () => { setEditId(null); setDraft(null); setMessage(""); };

  const save = (plan: Plan) => {
    if (!draft) return;
    startTransition(async () => {
      const result = await updateFlightPlanStrip(plan.id, draft);
      if (!result.ok) { setMessage(result.error ?? "No se pudieron guardar los cambios."); return; }
      setPlans((current) => current.map((item) => item.id === plan.id ? {
        ...item, ...draft, flight_level: draft.flight_level.replace(/^FL/i, ""), transponder: draft.transponder,
        notes: draft.remarks, sector_status: draft.sector_status,
      } : item));
      setMessage("Plan actualizado y disponible en todas las posiciones.");
      setEditId(null); setDraft(null);
    });
  };
  const handoff = (plan: Plan, position: string) => startTransition(async () => {
    const result = await transferFlightStrip(plan.id, position);
    if (!result.ok) { setMessage(result.error ?? "No se pudo transferir el strip."); return; }
    setPlans((current) => current.map((item) => item.id === plan.id ? { ...item, control_position_code: position } : item));
    setMessage(`${plan.callsign}: strip entregado a ${position}.`);
  });
  const connectPosition = () => {
    if (!selectedPosition) return;
    startTransition(async () => {
      setMessage("");
      const result = await connectFlightStripPosition(selectedPosition);
      if (!result.ok) { setMessage(result.error ?? "No se pudo conectar a la posición."); return; }
      const session = result.session as Position;
      setPositions((current) => [
        ...current.filter((item) => item.controller_name.trim().toLowerCase() !== controllerKey),
        session,
      ]);
      setSelectedPosition("");
      setMessage(`Conectado a ${session.position}.`);
    });
  };
  const disconnectPosition = () => startTransition(async () => {
    const result = await disconnectFlightStripPosition();
    if (!result.ok) { setMessage(result.error ?? "No se pudo desconectar la posición."); return; }
    setPositions((current) => current.filter((item) => item.controller_name.trim().toLowerCase() !== controllerKey));
    setMessage("Posición ATC desconectada.");
  });
  const dismissNotice = (notice: Notice) => startTransition(async () => {
    const result = await markFlightStripNotificationRead(notice.id);
    if (result.ok) setNotifications((current) => current.filter((item) => item.id !== notice.id));
  });

  return <main className="radar-grid min-h-screen bg-[#020617] px-4 py-8 text-white sm:px-6 sm:py-12">
    <section className="section-container max-w-[1500px]">
      <header className="panel mb-5 flex flex-wrap items-center justify-between gap-4 rounded-3xl p-5 sm:p-7">
        <div><p className="mono text-xs uppercase tracking-[0.25em] text-sky-300/70">PF24 · CONTROL OPERACIONAL</p><h1 className="mt-2 text-3xl font-extrabold sm:text-4xl">Flight Progress Strips</h1><p className="mt-2 text-sm text-slate-400">Planes compartidos con PFPilot · independiente de PFScope</p></div>
        <div className="flex flex-wrap items-center gap-2">
          {connectedPosition ? (
            <div className="rounded-xl border border-emerald-300/30 bg-emerald-300/10 px-3 py-2">
              <span className="mono block text-[9px] tracking-widest text-emerald-300/80">EN POSICIÓN</span>
              <strong className="mono text-sm text-emerald-100">{connectedPosition}</strong>
            </div>
          ) : (
            <select aria-label="Seleccionar posición ATC" value={selectedPosition} onChange={(event) => setSelectedPosition(event.target.value)} className="input-control h-10 max-w-[260px] rounded-lg px-3 text-sm">
              <option value="">Selecciona posición ATC</option>
              {ATC_POSITION_OPTIONS.map(([position, frequency]) => <option key={position} value={position}>{position} · {frequency}</option>)}
            </select>
          )}
          {connectedPosition ? (
            <button type="button" onClick={disconnectPosition} disabled={pending} className="rounded-xl border border-red-300/20 bg-red-300/10 px-4 py-2 text-sm font-semibold text-red-200 hover:bg-red-300/20 disabled:opacity-50">Desconectar</button>
          ) : (
            <button type="button" onClick={connectPosition} disabled={pending || !selectedPosition} className="rounded-xl border border-sky-300/20 bg-sky-300/10 px-4 py-2 text-sm font-semibold text-sky-100 hover:bg-sky-300/20 disabled:opacity-50">Conectar</button>
          )}
          <a href="/dashboard" className="rounded-xl border border-white/10 bg-slate-900 px-4 py-2 text-sm font-semibold text-slate-300 hover:border-sky-400 hover:text-sky-300">← Dashboard</a>
        </div>
      </header>

      {notifications.length > 0 && <section aria-live="polite" className="mb-5 space-y-2">
        {notifications.map((notice) => <div key={notice.id} className="flex items-start justify-between gap-3 rounded-2xl border border-amber-300/30 bg-amber-300/10 p-4">
          <div className="flex items-start gap-3"><span aria-hidden="true" className="mt-0.5 shrink-0 text-amber-300">●</span><div>
            <p className="font-semibold text-amber-100">{notice.event_type === "ground_position_opened" ? `${notice.payload.ground_controller ?? "GND"} inició sesión en ${notice.payload.ground_position ?? "GND"}` : `Nuevo relevo para ${notice.target_position ?? "posición ATC"}`}</p>
            <p className="mt-1 text-xs text-amber-100/70">{notice.event_type === "sector_handoff_available" ? `Posición receptora ${notice.payload.target_position ?? ""}: revisa los strips y coordina el relevo con ${notice.payload.source_position ?? "la posición vecina"}.` : `Vuelo ${notice.payload.callsign ?? ""} · ${notice.payload.from_position ?? "—"} → ${notice.payload.to_position ?? ""} · ${notice.payload.transferred_by ?? ""}`}</p>
          </div></div>
          <button type="button" onClick={() => dismissNotice(notice)} aria-label="Marcar aviso como visto" className="rounded-lg p-1 text-amber-100 hover:bg-white/10"><span aria-hidden="true">✓</span></button>
        </div>)}
      </section>}

      <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-4">
        {[["EN CONTROL", activeCount], ["PENDIENTES", pendingCount], ["SIN POSICIÓN", plans.filter((plan) => !plan.control_position_code).length], ["EMERGENCIAS", emergencyCount]].map(([label, value]) =>
          <div key={String(label)} className="panel rounded-2xl px-4 py-3"><p className="mono text-[10px] tracking-widest text-slate-400">{label}</p><p className="mono mt-1 text-xl font-bold text-white">{value}</p></div>)}
      </div>

      <section className="panel overflow-hidden rounded-2xl">
        <div className="flex flex-col gap-3 border-b border-white/10 p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2"><span className={`rounded-lg border px-2 py-1 mono text-[10px] ${realtimeConnected ? "border-emerald-300/20 bg-emerald-300/10 text-emerald-300" : "border-amber-300/20 bg-amber-300/10 text-amber-200"}`}>{realtimeConnected ? "TIEMPO REAL" : "REINTENTO · 15S"}</span><span className="text-xs text-slate-400">{filtered.length} strips visibles · {positions.length} posiciones online</span></div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input aria-label="Buscar vuelo" placeholder="Callsign o aeropuerto" value={search} onChange={(event) => setSearch(event.target.value)} className="input-control h-10 rounded-lg px-3 text-sm"/>
            <select aria-label="Filtrar por posición" value={filter} onChange={(event) => setFilter(event.target.value)} className="input-control h-10 rounded-lg px-3 text-sm">
              <option value="ALL">Todas las posiciones</option><option value="UNASSIGNED">Sin posición</option>
              {Array.from(new Set(positions.map((item) => item.position.toUpperCase()))).sort().map((position) => <option key={position} value={position}>{position}</option>)}
            </select>
          </div>
        </div>
        {message && <p role="status" className="border-b border-white/10 px-4 py-2 text-sm text-sky-200">{message}</p>}
        {filtered.length === 0 ? <div className="px-6 py-16 text-center"><span aria-hidden="true" className="mx-auto text-2xl text-slate-500">✈</span><p className="mt-3 font-semibold text-white">No hay planes activos</p><p className="mt-1 text-sm text-slate-400">Los nuevos planes aparecerán aquí automáticamente.</p></div> :
          <div className="space-y-3 overflow-x-auto p-3">
            {filtered.map((plan) => {
              const editing = editId === plan.id;
              const editField = (key: keyof EditValues, className = "") => <input aria-label={key} value={draft?.[key] ?? ""} onChange={(event) => update(key, event.target.value)} className={`strip-input ${className}`}/>;
              const editSelect = (key: keyof EditValues, values: string[]) => <select aria-label={key} value={draft?.[key] ?? ""} onChange={(event) => update(key, event.target.value)} className="strip-input">{values.map((value) => <option key={value} value={value}>{value}</option>)}</select>;
              const recentTransfers = transfers.filter((item) => item.flight_plan_id === plan.id).slice(0, 3);
              const emergency = ["7500", "7600", "7700"].includes(plan.transponder);
              return <article key={plan.id} className={`flight-strip ${emergency ? "flight-strip-emergency" : plan.flight_rules === "VFR" ? "flight-strip-vfr" : ""}`}>
                <div className="flex min-w-[1160px] items-stretch">
                  <div className="strip-cell w-[130px]"><span className="strip-label">CALLSIGN</span>{editing ? editField("callsign", "strip-primary") : <strong className="strip-primary">{plan.callsign}</strong>}<span className="strip-secondary">{String(plan.status).toUpperCase()}</span></div>
                  <div className="strip-cell w-[100px]"><span className="strip-label">AIRCRAFT</span>{editing ? editField("aircraft_type") : <strong>{plan.aircraft_type}</strong>}{editing ? editSelect("flight_rules", ["IFR", "VFR", "YFR", "ZFR"]) : <span className="strip-secondary">{plan.flight_rules}</span>}</div>
                  <div className="strip-cell w-[106px]"><span className="strip-label">DEP / RWY</span>{editing ? editField("departure_icao") : <strong>{plan.departure_icao}</strong>}{editing ? editField("assigned_runway") : <span className="strip-secondary">RWY {plan.assigned_runway || "—"}</span>}</div>
                  <div className="strip-cell min-w-[300px] flex-1"><span className="strip-label">ROUTE / DESTINATION</span>{editing ? editField("route", "w-full") : <strong className="strip-route">{plan.route}</strong>}<span className="strip-secondary">DEST {editing ? editField("arrival_icao", "w-[80px]") : plan.arrival_icao} · CLR {editing ? editField("cleared_route", "min-w-[120px] flex-1") : plan.cleared_route || plan.route}</span></div>
                  <div className="strip-cell w-[100px]"><span className="strip-label">LEVEL</span>{editing ? editField("flight_level") : <strong>FL{plan.flight_level}</strong>}<span className="strip-secondary">CLR {editing ? editField("cleared_level") : plan.cleared_level || plan.flight_level}</span></div>
                  <div className="strip-cell w-[96px]"><span className="strip-label">SQUAWK</span>{editing ? editField("transponder") : <strong className="font-mono">{plan.squawk || plan.transponder}</strong>}<span className="strip-secondary">{emergency ? "EMERGENCY" : "XPDR"}</span></div>
                  <div className="strip-cell w-[130px]"><span className="strip-label">SECTOR / CONTROL</span>{editing ? editSelect("sector_status", ["STUP", "PUSH", "TAXI_DEP", "DEP", "APP", "ARR", "TAXI_IN", "PARKED"]) : <strong>{statusLabel[plan.sector_status] ?? plan.sector_status}</strong>}<span className="strip-secondary">{plan.control_position_code || "UNASSIGNED"}</span></div>
                </div>
                <div className="flex min-w-[1160px] items-center gap-2 border-t border-[#c7b994] px-2 py-1.5">
                  <span className="strip-notes-label">RMK</span>{editing ? editField("remarks", "min-w-[180px] flex-1") : <span className="min-w-[180px] flex-1 truncate text-xs">{getVisibleFlightPlanNotes(plan.notes) || plan.strip_notes || "—"}</span>}
                  {editing && <>{editField("strip_notes", "min-w-[120px] max-w-[220px]")}{editField("squawk", "w-[76px]")}<button type="button" disabled={pending} onClick={() => save(plan)} className="strip-action"><span aria-hidden="true">▣</span> Guardar</button><button type="button" disabled={pending} onClick={cancel} className="strip-action"><span aria-hidden="true">×</span> Cancelar</button></>}
                  {!editing && <>{plan.status !== "PENDING" && <select aria-label={`Transferir ${plan.callsign}`} defaultValue="" onChange={(event) => event.target.value && handoff(plan, event.target.value)} className="strip-transfer"><option value="">Transferir a…</option>{Array.from(new Set(positions.map((item) => item.position.toUpperCase()))).filter((position) => position !== plan.control_position_code).sort().map((position) => <option key={position} value={position}>{position}</option>)}</select>}<button type="button" onClick={() => edit(plan)} className="strip-action"><span aria-hidden="true">✎</span> Editar plan</button></>}
                  {emergency && <span className="ml-auto flex items-center gap-1 font-mono text-xs font-bold text-red-800"><span aria-hidden="true">⚠</span>{plan.transponder} EMERGENCY</span>}
                </div>
                {recentTransfers.length > 0 && <div className="flex min-w-[1160px] flex-wrap gap-x-4 border-t border-[#c7b994] bg-[#e9e2d0] px-3 py-1.5 text-[10px] text-[#514b40]">{recentTransfers.map((item, index) => <span key={`${item.flight_plan_id}-${item.transferred_at}-${index}`} className="font-mono">{item.from_position_code || "—"} → {item.to_position_code} · {new Date(item.transferred_at).toLocaleTimeString("es-CL", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" })}Z · {item.transferred_by}{item.received_by ? ` → ${item.received_by}` : ""}</span>)}</div>}
              </article>;
            })}
          </div>}
        <footer className="border-t border-white/10 px-4 py-2 text-[11px] text-slate-500">Edición guardada en flight_plans · los pases y avisos quedan registrados · controlador: {initialData.controllerName}</footer>
      </section>
    </section>
  </main>;
}
