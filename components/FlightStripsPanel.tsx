"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { connectFlightStripPosition, disconnectFlightStripPosition, loadFlightStripData, markFlightStripNotificationRead, resetFlightStripAssignments, transferFlightStrip, updateFlightPlanStrip } from "@/app/actions/flightStrips";
import { supabase } from "@/lib/supabase";
import { ATC_FREQUENCIES } from "@/lib/atcFrequencies";
import { getFlightPlanExtraFieldsFromNotes, getGameCallsignFromNotes, getVisibleFlightPlanNotes } from "@/lib/flightPlanGameCallsign";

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
  alternate: string; cruise_speed: string; assigned_speed: string; wp: string;
};

const ATC_POSITION_OPTIONS = Object.entries({ ...ATC_FREQUENCIES, PF24_CTR: "---.---" }).sort(([left], [right]) => left.localeCompare(right));

const makeDraft = (plan: Plan): EditValues => {
  const extra = getFlightPlanExtraFieldsFromNotes(plan.notes);
  return {
    callsign: plan.callsign ?? "", aircraft_type: plan.aircraft_type ?? "", flight_rules: plan.flight_rules ?? "IFR",
    departure_icao: plan.departure_icao ?? "", arrival_icao: plan.arrival_icao ?? "", route: plan.route ?? "",
    flight_level: plan.flight_level ?? "", transponder: plan.transponder ?? "", remarks: getVisibleFlightPlanNotes(plan.notes),
    assigned_runway: plan.assigned_runway ?? "", cleared_route: plan.cleared_route ?? plan.route ?? "",
    cleared_level: plan.cleared_level ?? "", squawk: plan.squawk ?? "",
    strip_notes: plan.strip_notes ?? "", sector_status: plan.sector_status || "STUP",
    alternate: extra.alternate, cruise_speed: extra.cruiseSpeed, assigned_speed: extra.assignedSpeed ?? "", wp: extra.wp ?? "",
  };
};

export default function FlightStripsPanel({ initialData }: { initialData: { plans: Plan[]; positions: Position[]; notifications: Notice[]; transfers: Transfer[]; controllerName: string } }) {
  const [plans, setPlans] = useState(initialData.plans);
  const [destinationMetars, setDestinationMetars] = useState<Record<string, string>>({});
  const [positions, setPositions] = useState(initialData.positions);
  const [notifications, setNotifications] = useState(initialData.notifications);
  const [transfers, setTransfers] = useState(initialData.transfers);
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  type Job = {
    changes: Partial<EditValues>;
    base: Plan;
    busy?: boolean;
    timer?: number;
    error?: string;
  };
  const jobs = useRef(new Map<string, Job>());
  const revision = useRef(0);
  const [edits, setEdits] = useState<Record<string, Job>>({});
  const publish = (id: string, job: Job) => {
    const snapshot = { ...job };
    setEdits(current => ({ ...current, [id]: snapshot }));
  };

  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const [selectedPosition, setSelectedPosition] = useState("");
  const [ssrInputs, setSsrInputs] = useState<Record<string, string>>({});
  const [realtimeConnected, setRealtimeConnected] = useState(false);

  useEffect(() => {
    let alive = true;
    let refreshTimer: number | undefined;
    let refreshInProgress = false;
    const poll = async () => {
      if (!alive || document.hidden || refreshInProgress) return;
      refreshInProgress = true;
      try {
        const version = revision.current;
        const next = await loadFlightStripData();
        if (!alive) return;
        if (version === revision.current) setPlans(next.plans as Plan[]);
        else scheduleRefresh();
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

  const destinationStationsKey = useMemo(
    () => Array.from(new Set(plans.map((plan) => plan.arrival_icao.trim().toUpperCase()).filter(Boolean))).sort().join(","),
    [plans],
  );

  useEffect(() => {
    if (!destinationStationsKey) return;
    let active = true;
    const stations = destinationStationsKey.split(",");
    void Promise.all(stations.map(async (station) => {
      try {
        const response = await fetch(`/api/scope/metar?station=${encodeURIComponent(station)}`, { cache: "no-store" });
        const data = await response.json() as { raw?: string | null };
        return [station, response.ok && data.raw ? data.raw : "METAR NO DISPONIBLE"] as const;
      } catch {
        return [station, "METAR NO DISPONIBLE"] as const;
      }
    })).then((entries) => {
      if (active) setDestinationMetars((current) => ({ ...current, ...Object.fromEntries(entries) }));
    });
    return () => { active = false; };
  }, [destinationStationsKey]);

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
  const flush = async (id: string, job: Job) => {
    window.clearTimeout(job.timer);
    job.timer = undefined;
    if (job.busy || !Object.keys(job.changes).length) return;
    job.busy = true;
    job.error = undefined;
    const sent = job.changes;
    const keys = Object.keys(sent) as (keyof EditValues)[];
    publish(id, job);
    try {
      const result = await updateFlightPlanStrip(id, { ...makeDraft(job.base), ...sent }, keys);
      if (!result.ok) {
        job.error = result.error || "No se pudo guardar.";
      } else {
        revision.current++;
        job.base = { ...job.base, ...result.fields };
        setPlans(current => current.map(plan => plan.id === id ? { ...plan, ...result.fields } : plan));
        const remaining = { ...job.changes };
        for (const key of keys) {
          if (remaining[key] === sent[key]) delete remaining[key];
        }
        job.changes = remaining;
      }
    } catch {
      job.error = "Error de conexión.";
    } finally {
      job.busy = false;
      if (!Object.keys(job.changes).length) jobs.current.delete(id);
      if (job.error && sent !== job.changes) job.error = undefined;
      publish(id, job);
      if (!job.error && !job.timer && Object.keys(job.changes).length) void flush(id, job);
    }
  };

  const update = (plan: Plan, key: keyof EditValues, value: string) => {
    const job: Job = jobs.current.get(plan.id) ?? { base: plan, changes: {} };
    jobs.current.set(plan.id, job);
    job.base = plan;
    job.changes = { ...job.changes, [key]: value.toUpperCase() };
    job.error = undefined;
    window.clearTimeout(job.timer);
    job.timer = undefined;
    publish(plan.id, job);
  };

  const flushPending = (id: string) => {
    const job = jobs.current.get(id);
    if (job && !job.error) void flush(id, job);
  };

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (jobs.current.size) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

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
              const job = edits[plan.id];
              const draft = { ...makeDraft(plan), ...job?.changes };
              const editField = (key: keyof EditValues, className = "") => <input aria-label={key} placeholder={key === "strip_notes" ? "Text" : undefined} value={draft[key]} onChange={(event) => update(plan, key, event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); flushPending(plan.id); } }} className={`strip-input tm-value-input ${className}`}/>;
              const editSelect = (key: keyof EditValues, values: string[]) => <select aria-label={key} value={draft[key]} onChange={(event) => update(plan, key, event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") flushPending(plan.id); }} className="strip-input tm-value-input">{values.map((value) => <option key={value} value={value}>{key === "flight_rules" ? value.slice(0, 1) : value}</option>)}</select>;
              const recentTransfers = transfers.filter((item) => item.flight_plan_id === plan.id).slice(0, 3);
              return <article key={plan.id} className={`flight-strip tm-strip ${draft.flight_rules === "VFR" ? "flight-strip-vfr" : ""} ${["7500","7600","7700"].includes(draft.transponder) ? "flight-strip-emergency" : ""}`}>
                <div className="tm-titlebar">
                  <span>TRAFFIC MANAGER</span>
                </div>
                <div className="tm-flight-grid">
                  <div className="tm-column tm-destination">
                    <div className="tm-cell">{plan.departure_icao}</div>
                    <div className="tm-cell">{editSelect("flight_rules", ["IFR", "VFR", "YFR", "ZFR"])}</div>
                    <div className="tm-cell tm-last-cell">{plan.squawk && plan.squawk !== plan.transponder ? plan.squawk : ""}</div>
                  </div>
                  <div className="tm-column tm-aircraft">
                    <div className="tm-cell"><span className="tm-flight-level-prefix">FL</span>{editField("flight_level")}</div>
                    <div className="tm-cell">{plan.aircraft_type}</div>
                    <div className="tm-cell tm-last-cell">{editField("alternate")}</div>
                  </div>
                  <div className="tm-column tm-callsign">
                    <div className="tm-cell">{plan.callsign}</div>
                    <div className="tm-cell tm-readback">{getGameCallsignFromNotes(plan.notes) || plan.callsign}</div>
                    <div className="tm-cell tm-sector-handoff">
                      <span>STS</span>
                      {editSelect("sector_status", ["STUP","PUSH","TAXI_DEP","DEP","APP","ARR","TAXI_IN","PARKED"])}
                      <select aria-label={`Posición de control ${plan.callsign}`} className="tm-position-select" value={plan.control_position_code || ""} onChange={(event) => { if (event.target.value) handoff(plan, event.target.value); }}>
                        <option value="">—</option>
                        {ATC_POSITION_OPTIONS.map(([position]) => <option key={position} value={position}>{position}</option>)}
                      </select>
                    </div>
                  </div>
                  <div className="tm-column tm-arrival">
                    <div className="tm-cell">{plan.arrival_icao}</div>
                    <div className="tm-cell">{plan.squawk || ""}</div>
                    <div className="tm-cell tm-last-cell tm-d3-readout"><span>{draft.cleared_level ? `FL${draft.cleared_level.replace(/^FL/i, "").padStart(3, "0")}` : ""}</span><span>{draft.assigned_speed ? `SPD ${draft.assigned_speed}` : ""}</span></div>
                  </div>
                  <div className="tm-route-column">
                    <div className="tm-route">{plan.route}</div>
                    <div className="tm-route tm-route-empty"/>
                    <div className="tm-route tm-route-empty"/>
                    <div className="tm-remarks">{getVisibleFlightPlanNotes(plan.notes)}</div>
                  </div>
                </div>
                <div className="tm-message-row">
                  <div className="tm-free-text">{editField("strip_notes")}</div>
                  <button type="button" className="tm-dropdown" aria-label="Opciones de texto libre">▾</button>
                  <button type="button" className="tm-send" onClick={() => flushPending(plan.id)}>SEND</button>
                  <div className="tm-metar" title={destinationMetars[draft.arrival_icao.trim().toUpperCase()] ?? ""}>{destinationMetars[draft.arrival_icao.trim().toUpperCase()] ?? "Cargando…"}</div>
                </div>
                <div className="tm-actions">
                  <span className="tm-action-label tm-wp-label">WP</span>
                  <input aria-label="Procedimiento WP" value={draft.wp} onChange={(event) => update(plan, "wp", event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); flushPending(plan.id); } }} className="tm-procedure"/>
                  <span className="tm-action-label">ALT</span>
                  <button type="button" className="tm-adjust" aria-label="Bajar nivel" onClick={() => { const values = ["005","010","015","020","025","030","035","040","045","050","060","070","080","090","100","110","120","130","140","150","160","170","180","190","200"]; const index = values.indexOf(draft.cleared_level); const next = index < 0 ? 24 : Math.max(0, Math.min(values.length - 1, index - 1)); update(plan, "cleared_level", values[next]); }}>↓</button>
                  <button type="button" className="tm-adjust" aria-label="Subir nivel" onClick={() => { const values = ["005","010","015","020","025","030","035","040","045","050","060","070","080","090","100","110","120","130","140","150","160","170","180","190","200"]; const index = values.indexOf(draft.cleared_level); const next = index < 0 ? 0 : Math.max(0, Math.min(values.length - 1, index + 1)); update(plan, "cleared_level", values[next]); }}>↑</button>
                  <select aria-label="Altitud asignada" value={draft.cleared_level} onChange={(event) => update(plan, "cleared_level", event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") flushPending(plan.id); }} className="tm-assignment tm-assignment-select"><option value=""></option>{["005","010","015","020","025","030","035","040","045","050","060","070","080","090","100","110","120","130","140","150","160","170","180","190","200"].map((value) => <option key={value} value={value}>{value}</option>)}</select>
                  <button type="button" className="tm-select-arrow" aria-label="Opciones de altitud">▾</button>
                  <span className="tm-action-label">SPD</span>
                  <button type="button" className="tm-adjust" aria-label="Bajar velocidad" onClick={() => { const values = ["50","55","60","65","70","75","80","85","90","95","100","110","120","130","140","150","160","170","180","190","200","210","220","230","240","250"]; const index = values.indexOf(draft.assigned_speed); const next = index < 0 ? 25 : Math.max(0, Math.min(values.length - 1, index - 1)); update(plan, "assigned_speed", values[next]); }}>↓</button>
                  <button type="button" className="tm-adjust" aria-label="Subir velocidad" onClick={() => { const values = ["50","55","60","65","70","75","80","85","90","95","100","110","120","130","140","150","160","170","180","190","200","210","220","230","240","250"]; const index = values.indexOf(draft.assigned_speed); const next = index < 0 ? 0 : Math.max(0, Math.min(values.length - 1, index + 1)); update(plan, "assigned_speed", values[next]); }}>↑</button>
                  <select aria-label="Velocidad asignada" value={draft.assigned_speed} onChange={(event) => update(plan, "assigned_speed", event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") flushPending(plan.id); }} className="tm-assignment tm-assignment-select"><option value=""></option>{["50","55","60","65","70","75","80","85","90","95","100","110","120","130","140","150","160","170","180","190","200","210","220","230","240","250"].map((value) => <option key={value} value={value}>{value}</option>)}</select>
                  <button type="button" className="tm-select-arrow" aria-label="Opciones de velocidad">▾</button>
                  <button type="button" aria-label="Enviar asignaciones" className="tm-check" onClick={() => flushPending(plan.id)}>✓</button>
                  <button type="button" aria-label="Reiniciar vuelo" className="tm-delete" disabled={pending} onClick={() => startTransition(async () => { const job = jobs.current.get(plan.id); if (job?.timer) window.clearTimeout(job.timer); jobs.current.delete(plan.id); const result = await resetFlightStripAssignments(plan.id); if (!result.ok) { setMessage(result.error ?? "No se pudo reiniciar el vuelo."); return; } setEdits(current => { const next = { ...current }; delete next[plan.id]; return next; }); setPlans(current => current.map(item => item.id === plan.id ? { ...item, squawk: null, strip_notes: null, cleared_level: null, sector_status: "STUP" } : item)); setSsrInputs(current => ({ ...current, [plan.id]: "" })); setMessage(`${plan.callsign}: strip reiniciada.`); })}>DEL</button>
                  <button type="button" aria-label="SSR asignado" className="tm-squawk-button">SQK</button>
                  <input aria-label="Ingresar SSR" placeholder="----" value={ssrInputs[plan.id] ?? ""} onChange={(event) => setSsrInputs(current => ({ ...current, [plan.id]: event.target.value.replace(/[^0-7]/g, "").slice(0, 4) }))} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); const code = (ssrInputs[plan.id] ?? "").trim(); if (/^[0-7]{4}$/.test(code)) { update(plan, "squawk", code); setMessage(`${plan.callsign}: SSR ${code} pendiente de confirmar.`); flushPending(plan.id); } } }} className="tm-assignment tm-ssr-input"/>
                  <button type="button" aria-label="Enviar SSR" className="tm-req-ssr" onClick={() => { const code = (ssrInputs[plan.id] ?? "").trim(); if (!/^[0-7]{4}$/.test(code)) { setMessage("Ingresa un SSR válido de cuatro dígitos entre 0 y 7."); return; } update(plan, "squawk", code); setMessage(`${plan.callsign}: SSR ${code} pendiente de confirmar.`); }}>REQ SSR</button>
                  {job?.error ? <span role="alert" className="tm-error">{job.error}</span> : job && Object.keys(job.changes).length > 0 && <span role="status" className="tm-saving">Guardando…</span>}
                </div>
              </article>;
            })}
          </div>}
        <footer className="border-t border-white/10 px-4 py-2 text-[11px] text-slate-500">Los cambios requieren ✓ o Enter para confirmarse · Edición guardada en flight_plans · los pases y avisos quedan registrados · controlador: {initialData.controllerName}</footer>
      </section>
    </section>
  </main>;
}
