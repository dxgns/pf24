"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { connectFlightStripPosition, disconnectFlightStripPosition, loadFlightStripData, markFlightStripNotificationRead, resetFlightStripAssignments, updateFlightPlanStrip } from "@/app/actions/flightStrips";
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
    strip_notes: plan.strip_notes ?? "", sector_status: (plan.sector_status ?? "").toUpperCase() === "STUP" ? "" : (plan.sector_status ?? ""),
    alternate: extra.alternate, cruise_speed: extra.cruiseSpeed, assigned_speed: extra.assignedSpeed ?? "", wp: extra.wp ?? "",
  };
};

export default function FlightStripsPanel({ initialData }: { initialData: { plans: Plan[]; positions: Position[]; notifications: Notice[]; transfers: Transfer[]; controllerName: string } }) {
  const [plans, setPlans] = useState(initialData.plans);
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
  const [assignmentInputs, setAssignmentInputs] = useState<Record<string, { cleared_level?: string; assigned_speed?: string }>>({});
  const [wpInputs, setWpInputs] = useState<Record<string, string>>({});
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
    const timer = window.setInterval(() => { if (!document.hidden) void poll(); }, 5000);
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
    publish(plan.id, job);
    job.timer = window.setTimeout(() => {
      const current = jobs.current.get(plan.id);
      if (current) void flush(plan.id, current);
    }, 650);
  };

  const commitAssignments = async (plan: Plan) => {
    const staged = assignmentInputs[plan.id];
    if (staged?.cleared_level !== undefined) update(plan, "cleared_level", staged.cleared_level);
    if (staged?.assigned_speed !== undefined) update(plan, "assigned_speed", staged.assigned_speed);
    setAssignmentInputs((current) => { const next = { ...current }; delete next[plan.id]; return next; });
    const job = jobs.current.get(plan.id);
    if (job) await flush(plan.id, job);
  };

  const commitWp = async (plan: Plan) => {
    const value = (wpInputs[plan.id] ?? "").trim();
    if (!value) return;
    update(plan, "wp", value);
    const job = jobs.current.get(plan.id);
    if (job) {
      await flush(plan.id, job);
      if (!job.error && !Object.keys(job.changes).length) {
        setWpInputs((current) => ({ ...current, [plan.id]: "" }));
      }
    }
  };

  const commitStrip = async (plan: Plan) => {
    await commitAssignments(plan);
    await commitWp(plan);
    flushPending(plan.id);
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

  const requestSsr = (plan: Plan) => {
    const reserved = new Set(["0000", "7500", "7600", "7700", "7777"]);
    const used = new Set(plans.flatMap((item) => [item.transponder, item.squawk]).filter((value): value is string => Boolean(value)));
    const available: string[] = [];
    for (let number = 1; number <= 7777; number++) {
      const code = String(number).padStart(4, "0");
      if (/^[0-7]{4}$/.test(code) && !reserved.has(code) && !used.has(code)) available.push(code);
    }
    if (!available.length) { setMessage("No hay códigos SSR disponibles."); return; }
    const code = available[Math.floor(Math.random() * available.length)];
    setSsrInputs((current) => ({ ...current, [plan.id]: code }));
    setMessage(`${plan.callsign}: SSR ${code} asignado; presiona Enter para confirmar.`);
  };

  const commitSsr = async (plan: Plan) => {
    const code = (ssrInputs[plan.id] ?? "").trim();
    if (!/^[0-7]{4}$/.test(code) || ["0000", "7500", "7600", "7700", "7777"].includes(code)) {
      setMessage("Ingresa un SSR válido de cuatro dígitos octales; los códigos reservados no se pueden asignar.");
      return;
    }
    update(plan, "squawk", code);
    const job = jobs.current.get(plan.id);
    if (job) {
      await flush(plan.id, job);
      if (!job.error && !Object.keys(job.changes).length) {
        setSsrInputs((current) => ({ ...current, [plan.id]: "" }));
        setMessage(`${plan.callsign}: SSR ${code} confirmado en ASSR.`);
      }
    }
  };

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
          <div className="flex flex-wrap items-center gap-2" aria-hidden="true"></div>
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
              const editField = (key: keyof EditValues, className = "") => <input aria-label={key} placeholder={key === "strip_notes" ? "Text" : undefined} value={draft[key]} onChange={(event) => update(plan, key, event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); flushPending(plan.id); } }} className={`strip-input tm-value-input ${className}`}/>;
              const editRoute = <textarea aria-label="Ruta" rows={2} value={draft.route} onChange={(event) => update(plan, "route", event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.stopPropagation(); flushPending(plan.id); } }} className="strip-input tm-value-input tm-route-input"/>
              const editSelect = (key: keyof EditValues, values: string[]) => <select aria-label={key} value={draft[key]} onChange={(event) => update(plan, key, event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); flushPending(plan.id); } }} className="strip-input tm-value-input">{values.map((value) => <option key={value} value={value}>{key === "flight_rules" ? value.slice(0, 1) : value}</option>)}</select>;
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
                      <select aria-label={`STS ${plan.callsign}`} className="tm-position-select" value={draft.sector_status} onChange={(event) => update(plan, "sector_status", event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); flushPending(plan.id); } }}>
                        <option value=""></option>
                        {["STUP","PUSH","TAXI_DEP","DEP","APP","ARR","TAXI_IN","PARKED"].map((status) => <option key={status} value={status}>{status}</option>)}
                      </select>
                    </div>
                  </div>
                  <div className="tm-column tm-arrival">
                    <div className="tm-cell">{plan.arrival_icao}</div>
                    <div className="tm-cell">{plan.squawk || ""}</div>
                    <div className="tm-cell tm-last-cell tm-d3-readout"><span>{plan.cleared_level ? `FL${String(plan.cleared_level).replace(/^FL/i, "").padStart(3, "0")}` : ""}</span><span>{getFlightPlanExtraFieldsFromNotes(plan.notes).assignedSpeed ? `SPD ${getFlightPlanExtraFieldsFromNotes(plan.notes).assignedSpeed}` : ""}</span></div>
                  </div>
                  <div className="tm-route-column">
                    <div className="tm-route tm-route-entry" title={draft.route}>{editRoute}</div>
                    <div className="tm-route tm-route-empty"/>
                    <div className="tm-remarks">{getVisibleFlightPlanNotes(plan.notes)}</div>
                  </div>
                </div>
                <div className="tm-message-row">
                  <div className="tm-free-text">{editField("strip_notes")}</div>
                  <button type="button" className="tm-dropdown" aria-label="Opciones de texto libre">▾</button>
                  <button type="button" className="tm-send" onClick={() => { void commitStrip(plan); }}>SEND</button>
                  <div className="tm-metar tm-wp-readback" title={getFlightPlanExtraFieldsFromNotes(plan.notes).wp ?? ""}>{getFlightPlanExtraFieldsFromNotes(plan.notes).wp ?? ""}</div>
                </div>
                <div className="tm-actions">
                  <span className="tm-action-label tm-wp-label">WP</span>
                  <input aria-label="Procedimiento WP" value={wpInputs[plan.id] ?? ""} onChange={(event) => setWpInputs((current) => ({ ...current, [plan.id]: event.target.value.toUpperCase().slice(0, 30) }))} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void commitWp(plan); } }} className="tm-procedure"/>
                  <span className="tm-action-label">ALT</span>
                  <button type="button" className="tm-adjust" aria-label="Bajar nivel" onClick={() => { const values = ["200","190","180","170","160","150","140","130","120","110","100","090","080","070","060","050","045","040","035","030","025","020","015","010","005"]; const current = assignmentInputs[plan.id]?.cleared_level ?? plan.cleared_level ?? ""; const index = values.indexOf(current); const next = index < 0 ? values.length - 1 : Math.max(0, Math.min(values.length - 1, index + 1)); setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], cleared_level: values[next] } })); }}>↓</button>
                  <button type="button" className="tm-adjust" aria-label="Subir nivel" onClick={() => { const values = ["200","190","180","170","160","150","140","130","120","110","100","090","080","070","060","050","045","040","035","030","025","020","015","010","005"]; const current = assignmentInputs[plan.id]?.cleared_level ?? plan.cleared_level ?? ""; const index = values.indexOf(current); const next = index < 0 ? 0 : Math.max(0, Math.min(values.length - 1, index - 1)); setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], cleared_level: values[next] } })); }}>↑</button>
                  <select aria-label="Altitud asignada" value={assignmentInputs[plan.id]?.cleared_level ?? plan.cleared_level ?? ""} onChange={(event) => setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], cleared_level: event.target.value } }))} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void commitAssignments(plan); } }} className="tm-assignment tm-assignment-select"><option value=""></option>{["200","190","180","170","160","150","140","130","120","110","100","090","080","070","060","050","045","040","035","030","025","020","015","010","005"].map((value) => <option key={value} value={value}>{value}</option>)}</select>
                  <button type="button" className="tm-select-arrow" aria-label="Opciones de altitud">▾</button>
                  <span className="tm-action-label">SPD</span>
                  <button type="button" className="tm-adjust" aria-label="Bajar velocidad" onClick={() => { const values = ["250","240","230","220","210","200","190","180","170","160","150","140","130","120","110","100","95","90","85","80","75","70","65","60","55","50"]; const current = assignmentInputs[plan.id]?.assigned_speed ?? getFlightPlanExtraFieldsFromNotes(plan.notes).assignedSpeed ?? ""; const index = values.indexOf(current); const next = index < 0 ? values.length - 1 : Math.max(0, Math.min(values.length - 1, index + 1)); setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], assigned_speed: values[next] } })); }}>↓</button>
                  <button type="button" className="tm-adjust" aria-label="Subir velocidad" onClick={() => { const values = ["250","240","230","220","210","200","190","180","170","160","150","140","130","120","110","100","95","90","85","80","75","70","65","60","55","50"]; const index = values.indexOf(draft.assigned_speed); const next = index < 0 ? 0 : Math.max(0, Math.min(values.length - 1, index + 1)); update(plan, "assigned_speed", values[next]); }}>↑</button>
                  <select aria-label="Velocidad asignada" value={assignmentInputs[plan.id]?.assigned_speed ?? getFlightPlanExtraFieldsFromNotes(plan.notes).assignedSpeed ?? ""} onChange={(event) => setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], assigned_speed: event.target.value } }))} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void commitAssignments(plan); } }} className="tm-assignment tm-assignment-select"><option value=""></option>{["250","240","230","220","210","200","190","180","170","160","150","140","130","120","110","100","95","90","85","80","75","70","65","60","55","50"].map((value) => <option key={value} value={value}>{value}</option>)}</select>
                  <button type="button" className="tm-select-arrow" aria-label="Opciones de velocidad">▾</button>
                  <button type="button" aria-label="Enviar asignaciones" className="tm-check" onClick={() => { void commitStrip(plan); }}>✓</button>
                  <button type="button" aria-label="Reiniciar vuelo" className="tm-delete" disabled={pending} onClick={() => startTransition(async () => { const job = jobs.current.get(plan.id); if (job?.timer) window.clearTimeout(job.timer); jobs.current.delete(plan.id); const result = await resetFlightStripAssignments(plan.id); if (!result.ok) { setMessage(result.error ?? "No se pudo reiniciar el vuelo."); return; } setEdits(current => { const next = { ...current }; delete next[plan.id]; return next; }); setPlans(current => current.map(item => item.id === plan.id ? { ...item, squawk: null, strip_notes: null, cleared_level: null, sector_status: "STUP" } : item)); setSsrInputs(current => ({ ...current, [plan.id]: "" })); setMessage(`${plan.callsign}: strip reiniciada.`); })}>DEL</button>
                  <button type="button" aria-label="SSR asignado" className="tm-squawk-button">SQK</button>
                  <input aria-label="Ingresar SSR" placeholder="----" value={ssrInputs[plan.id] ?? ""} onChange={(event) => setSsrInputs(current => ({ ...current, [plan.id]: event.target.value.replace(/[^0-7]/g, "").slice(0, 4) }))} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void commitSsr(plan); } }} className="tm-assignment tm-ssr-input"/>
                  <button type="button" aria-label="Solicitar SSR" className="tm-req-ssr" onClick={() => requestSsr(plan)}>REQ SSR</button>
                  {job?.error ? <span role="alert" className="tm-error">{job.error}</span> : job && Object.keys(job.changes).length > 0 && <span role="status" className="tm-saving">{job.busy ? "Guardando…" : "Pendiente…"}</span>}
                </div>
              </article>;
            })}
          </div>}
        <footer className="border-t border-white/10 px-4 py-2 text-[11px] text-slate-500">Los cambios se guardan automáticamente · ✓ o Enter fuerza el guardado · edición guardada en flight_plans · controlador: {initialData.controllerName}</footer>
      </section>
    </section>
  </main>;
}
