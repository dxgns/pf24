"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { connectFlightStripPosition, disconnectFlightStripPosition, loadFlightStripData, markFlightStripNotificationRead, resetFlightStripAssignments, updateFlightPlanStrip } from "@/app/actions/flightStrips";
import { supabase } from "@/lib/supabase";
import ScopeAtisDialogV2 from "@/components/scope/ScopeAtisDialogV2";
import { ATC_FREQUENCIES, ATC_SECTOR_NAMES } from "@/lib/atcFrequencies";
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
type FacilityCode = "DEL" | "GND" | "TWR" | "APP" | "CTR";
type ConnectForm = {callsign:string;facility:FacilityCode|"";rating:string;server:string;password:string;discordName:string;robloxName:string;info4:string};
const EMPTY_CONNECT_FORM:ConnectForm = {callsign:"",facility:"",rating:"",server:"AUTOMATIC",password:"",discordName:"",robloxName:"",info4:""};
const FACILITY_LABELS:Array<{value:FacilityCode;label:string}> = [{value:"DEL",label:"Delivery"},{value:"GND",label:"Ground"},{value:"TWR",label:"Tower"},{value:"APP",label:"Approach"},{value:"CTR",label:"Center"}];
const FACILITY_INFO:Record<FacilityCode,string> = {DEL:"AUTORIZACIONES/DELIVERY",GND:"SUPERFICIE/GROUND",TWR:"TORRE/TOWER",APP:"APROXIMACION/APPROACH",CTR:"CENTRO/CENTER"};
const AIRPORT_NAMES:Record<string,string> = {MDPC:"Punta Cana",MDST:"Santiago",MTCA:"Les Cayes",MDCR:"Cabo Rojo",MDAB:"Arroyo Barril",LCLK:"Larnaca",LCPH:"Paphos",LCRA:"Akrotiri",PAFA:"Fairbanks",EGHC:"Land’s End",X2BH:"X2BH",EGCK:"Caernarfon",EGHJ:"Bembridge",EGFF:"Cardiff",EGLC:"London City",EGKK:"Gatwick",LPMA:"Madeira"};
const PDC_AIRPORTS = new Set(["MDPC","LCLK","GCLP","LEMH","EGKK"]);
const CONNECT_PROFILE_KEY = "pf24_scope_profile_v1";
function callsignMatchesFacility(callsign:string,facility:FacilityCode|"") { return Boolean(callsign.trim() && facility && callsign.trim().toUpperCase().endsWith("_"+facility)); }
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

export default function FlightStripsPanel({ initialData }: { initialData: { plans: Plan[]; positions: Position[]; notifications: Notice[]; transfers: Transfer[]; controllerName: string; controllerRating: string } }) {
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
  const [connectForm,setConnectForm] = useState<ConnectForm>({...EMPTY_CONNECT_FORM,rating:initialData.controllerRating});
  useEffect(()=>{try{const p=JSON.parse(localStorage.getItem(CONNECT_PROFILE_KEY)||"{}") as Partial<ConnectForm>;setConnectForm(v=>({...v,password:p.password||"",discordName:p.discordName||"",robloxName:p.robloxName||""}));}catch{}},[]);
  useEffect(()=>{try{localStorage.setItem(CONNECT_PROFILE_KEY,JSON.stringify({password:connectForm.password,discordName:connectForm.discordName,robloxName:connectForm.robloxName}));}catch{}},[connectForm.password,connectForm.discordName,connectForm.robloxName]);
  const [showConnectionDialog, setShowConnectionDialog] = useState(false);
  const [openStripIds, setOpenStripIds] = useState<string[]>([]);
  const [contextMenu, setContextMenu] = useState<{x:number;y:number;plan:Plan}|null>(null);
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
    const manualCommitFields = new Set<keyof EditValues>(["cleared_level", "assigned_speed", "squawk", "wp"]);
    if (!manualCommitFields.has(key)) {
      job.timer = window.setTimeout(() => {
        const current = jobs.current.get(plan.id);
        if (current) void flush(plan.id, current);
      }, 650);
    }
  };

  const commitStrip = async (plan: Plan) => {
    const stagedAssignments = assignmentInputs[plan.id] ?? {};
    const hasWpInput = Object.prototype.hasOwnProperty.call(wpInputs, plan.id);
    const hasSsrInput = Object.prototype.hasOwnProperty.call(ssrInputs, plan.id);
    const stagedWp = (wpInputs[plan.id] ?? "").trim();
    const stagedSsr = (ssrInputs[plan.id] ?? "").trim();

    // Merge every pending field from this strip into one job before sending it.
    const job: Job = jobs.current.get(plan.id) ?? { base: plan, changes: {} };
    jobs.current.set(plan.id, job);
    job.base = plan;
    if (stagedAssignments.cleared_level !== undefined) job.changes.cleared_level = stagedAssignments.cleared_level;
    if (stagedAssignments.assigned_speed !== undefined) job.changes.assigned_speed = stagedAssignments.assigned_speed;
    if (hasWpInput) job.changes.wp = stagedWp;
    if (hasSsrInput && stagedSsr) {
      if (!/^[0-7]{4}$/.test(stagedSsr) || ["0000", "7500", "7600", "7700", "7777"].includes(stagedSsr)) {
        setMessage("Ingresa un SSR válido de cuatro dígitos octales; los códigos reservados no se pueden asignar.");
        return;
      }
      job.changes.squawk = stagedSsr;
    }
    window.clearTimeout(job.timer);
    job.timer = undefined;
    job.error = undefined;
    publish(plan.id, job);

    if (hasWpInput) setWpInputs((current) => { const next = { ...current }; delete next[plan.id]; return next; });
    if (hasSsrInput && stagedSsr) setSsrInputs((current) => ({ ...current, [plan.id]: "" }));

    await flush(plan.id, job);
    if (!job.error && !Object.keys(job.changes).length) {
      setAssignmentInputs((current) => ({ ...current, [plan.id]: { cleared_level: "", assigned_speed: "" } }));
    }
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
      const result = await connectFlightStripPosition(selectedPosition, connectForm.facility);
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

  return <main className="pfstrips-shell min-h-screen bg-[#444] px-4 py-8 text-white sm:px-6 sm:py-12">
    <section className="section-container max-w-[1500px]">
      <header className="panel mb-5 rounded-3xl p-5 sm:p-8">
        <div className="flex items-center justify-between gap-4"><a href="/dashboard" className="rounded-xl border border-white/15 bg-slate-900/70 px-4 py-2 text-sm font-semibold text-slate-200">← Regresar</a><span className="mono text-xs tracking-widest text-slate-400">PF24 · BETA</span></div>
        <div className="mt-7"><p className="mono text-xs uppercase tracking-[0.25em] text-sky-300/70">PILOT FLIGHT ASSISTANT</p><h1 className="mt-2 text-4xl font-extrabold sm:text-5xl">PFStrips</h1><p className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">Entorno modular de gestión de strips para controladores PF24. Las herramientas se abren por apartado para mantener la pantalla limpia durante la operación.</p></div>
        <div className="mt-6 flex flex-wrap items-center gap-2">{connectedPosition ? <span className="mono rounded-lg border border-emerald-300/30 bg-emerald-300/10 px-3 py-2 text-xs text-emerald-200">EN POSICIÓN · {ATC_FREQUENCIES[connectedPosition] ?? "---.---"} - {connectedPosition.split("_")[0]}</span> : <span className="mono rounded-lg border border-white/10 bg-slate-950/50 px-3 py-2 text-xs text-slate-400">SIN CONEXIÓN ATC</span>}<button type="button" onClick={() => setShowConnectionDialog(true)} className="rounded-xl border border-sky-300/25 bg-sky-300/10 px-4 py-2 text-sm font-semibold text-sky-100">Conectar</button>{connectedPosition && <button type="button" onClick={disconnectPosition} disabled={pending} className="rounded-xl border border-red-300/20 bg-red-300/10 px-4 py-2 text-sm font-semibold text-red-200">Desconectar</button>}</div>
      </header>

      {!openStripIds.length ? <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]"><section className="pfstrips-traffic-list min-w-0 overflow-hidden rounded-xl border border-cyan-300/20 bg-[#555] shadow-[0_8px_28px_rgba(0,0,0,.28)]">
        <div className="border-b border-cyan-300/15 bg-[#0b1d32] p-4"><p className="mono text-[10px] font-bold tracking-[0.22em] text-cyan-300/70">PF24 · TRAFFIC MANAGER</p><h2 className="mt-1 font-mono text-lg font-bold tracking-wide text-slate-100">TRAFFIC LIST</h2><p className="mt-1 text-xs text-slate-400">Selecciona un callsign para abrir su strip. Clic derecho para ver acciones.</p><input aria-label="Buscar callsign" placeholder="Buscar callsign o aeropuerto" value={search} onChange={(event) => setSearch(event.target.value)} className="mt-3 h-9 w-full max-w-sm rounded-md border border-cyan-300/15 bg-[#020b18] px-3 font-mono text-xs text-slate-100 outline-none placeholder:text-slate-500 focus:border-cyan-300/50"/></div>
        {filtered.length ? <div className="divide-y divide-cyan-300/10 bg-[#050f1e]">{filtered.map((plan) => <button key={plan.id} type="button" onClick={() => setOpenStripIds([plan.id])} onContextMenu={(event) => {event.preventDefault();setContextMenu({x:event.clientX,y:event.clientY,plan});}} className="pfstrips-callsign-row group flex w-full items-center justify-between gap-4 border-l-2 border-transparent px-4 py-3 text-left transition-colors"><span className="mono font-semibold tracking-wide text-cyan-100 group-hover:text-white">{plan.callsign}</span><span className="font-mono text-[11px] text-slate-400">{plan.departure_icao} <span className="text-cyan-300/60">→</span> {plan.arrival_icao}</span></button>)}</div> : <div className="bg-[#050f1e] px-6 py-16 text-center font-mono text-xs text-slate-500">NO ACTIVE FLIGHT PLANS</div>}
      </section><ScopeAtisDialogV2 controllerName={initialData.controllerName} embedded connectedOverride={Boolean(connectedPosition)} /></div> : <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]">
      <section className="panel min-w-0 overflow-hidden rounded-2xl">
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
        {filtered.length === 0 ? <div className="px-6 py-16 text-center"><span aria-hidden="true" className="mx-auto text-2xl text-slate-500">✈</span><p className="mt-3 font-semibold text-white">No hay planes activos</p><p className="mt-1 text-sm text-slate-400">Los nuevos planes aparecerán aquí automáticamente.</p></div> :
          <div className="flight-strips-list w-full min-w-0 space-y-3 p-3">
            {filtered.filter((plan) => openStripIds.includes(plan.id)).map((plan) => {
              const job = edits[plan.id];
              const draft = { ...makeDraft(plan), ...job?.changes };
              const editField = (key: keyof EditValues, className = "") => <input aria-label={key}  value={draft[key]} onChange={(event) => update(plan, key, event.target.value)}  className={`strip-input tm-value-input ${className}`}/>;
              const editRoute = <textarea aria-label="Ruta" rows={2} value={draft.route} onChange={(event) => update(plan, "route", event.target.value)}  className="strip-input tm-value-input tm-route-input"/>
              const editSelect = (key: keyof EditValues, values: string[]) => <select aria-label={key} value={draft[key]} onChange={(event) => update(plan, key, event.target.value)}  className="strip-input tm-value-input">{values.map((value) => <option key={value} value={value}>{key === "flight_rules" ? value.slice(0, 1) : value}</option>)}</select>;
              const recentTransfers = transfers.filter((item) => item.flight_plan_id === plan.id).slice(0, 3);
              return <article key={plan.id} tabIndex={0} onClickCapture={(event) => { const target = event.target; if (!(target instanceof Element) || !target.closest("input,textarea,select,button,a")) event.currentTarget.focus(); }} onKeyDownCapture={(event) => { if (event.key === "Enter" && !(event.target instanceof HTMLTextAreaElement && event.shiftKey)) { event.preventDefault(); event.stopPropagation(); void commitStrip(plan); } }} className={`flight-strip tm-strip ${draft.flight_rules === "VFR" ? "flight-strip-vfr" : ""} ${["7500","7600","7700"].includes(draft.transponder) ? "flight-strip-emergency" : ""}`}>
                <div className="tm-titlebar">
                  <span>TRAFFIC MANAGER · {plan.callsign}</span><button type="button" aria-label="Cerrar strip" onClick={() => setOpenStripIds((ids) => ids.filter((id) => id !== plan.id))} className="ml-auto h-5 w-6 border border-white/20 bg-black/20 text-sm leading-none text-white">×</button>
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
                      <select aria-label={`STS ${plan.callsign}`} className="tm-position-select" value={draft.sector_status} onChange={(event) => update(plan, "sector_status", event.target.value)} >
                        <option value=""></option>
                        {["PUSH","TAXI_DEP","DEP","APP","ARR","TAXI_IN","PARKED"].map((status) => <option key={status} value={status}>{status}</option>)}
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
                  <div className="tm-free-text"><span className="tm-text-label">TEXT</span>{editField("strip_notes", "tm-text-input")}</div>
                  <button type="button" className="tm-dropdown" aria-label="Opciones de texto libre">▾</button>
                  <button type="button" className="tm-send" onClick={() => { void commitStrip(plan); }}>SEND</button>
                  <div className="tm-metar tm-wp-readback" title={getFlightPlanExtraFieldsFromNotes(plan.notes).wp ?? ""}>{getFlightPlanExtraFieldsFromNotes(plan.notes).wp ?? ""}</div>
                </div>
                <div className="tm-actions">
                  <span className="tm-action-label tm-wp-label">WP</span>
                  <input aria-label="Procedimiento WP" value={wpInputs[plan.id] ?? ""} onChange={(event) => setWpInputs((current) => ({ ...current, [plan.id]: event.target.value.toUpperCase().slice(0, 30) }))}  className="tm-procedure"/>
                  <span className="tm-action-label">ALT</span>
                  <button type="button" className="tm-adjust" aria-label="Bajar nivel" onClick={() => { const values = ["200","190","180","170","160","150","140","130","120","110","100","090","080","070","060","050","045","040","035","030","025","020","015","010","005"]; const current = assignmentInputs[plan.id]?.cleared_level ?? plan.cleared_level ?? ""; const index = values.indexOf(current); const next = index < 0 ? values.length - 1 : Math.max(0, Math.min(values.length - 1, index + 1)); setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], cleared_level: values[next] } })); }}>↓</button>
                  <button type="button" className="tm-adjust" aria-label="Subir nivel" onClick={() => { const values = ["200","190","180","170","160","150","140","130","120","110","100","090","080","070","060","050","045","040","035","030","025","020","015","010","005"]; const current = assignmentInputs[plan.id]?.cleared_level ?? plan.cleared_level ?? ""; const index = values.indexOf(current); const next = index < 0 ? 0 : Math.max(0, Math.min(values.length - 1, index - 1)); setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], cleared_level: values[next] } })); }}>↑</button>
                  <span className="tm-assignment-wrap" onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.querySelector("select")?.showPicker?.(); }}><select aria-label="Altitud asignada" value={assignmentInputs[plan.id]?.cleared_level ?? ""} onChange={(event) => setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], cleared_level: event.target.value } }))}  className="tm-assignment tm-assignment-select"><option value=""></option>{["200","190","180","170","160","150","140","130","120","110","100","090","080","070","060","050","045","040","035","030","025","020","015","010","005"].map((value) => <option key={value} value={value}>{value}</option>)}</select></span>
                  
                  <span className="tm-action-label">SPD</span>
                  <button type="button" className="tm-adjust" aria-label="Bajar velocidad" onClick={() => { const values = ["250","240","230","220","210","200","190","180","170","160","150","140","130","120","110","100","95","90","85","80","75","70","65","60","55","50"]; const current = assignmentInputs[plan.id]?.assigned_speed ?? getFlightPlanExtraFieldsFromNotes(plan.notes).assignedSpeed ?? ""; const index = values.indexOf(current); const next = index < 0 ? values.length - 1 : Math.max(0, Math.min(values.length - 1, index + 1)); setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], assigned_speed: values[next] } })); }}>↓</button>
                  <button type="button" className="tm-adjust" aria-label="Subir velocidad" onClick={() => { const values = ["250","240","230","220","210","200","190","180","170","160","150","140","130","120","110","100","95","90","85","80","75","70","65","60","55","50"]; const current = assignmentInputs[plan.id]?.assigned_speed ?? getFlightPlanExtraFieldsFromNotes(plan.notes).assignedSpeed ?? ""; const index = values.indexOf(current); const next = index < 0 ? 0 : Math.max(0, Math.min(values.length - 1, index + 1)); setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], assigned_speed: values[next] } })); }}>↑</button>
                  <span className="tm-assignment-wrap" onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.querySelector("select")?.showPicker?.(); }}><select aria-label="Velocidad asignada" value={assignmentInputs[plan.id]?.assigned_speed ?? ""} onChange={(event) => setAssignmentInputs((state) => ({ ...state, [plan.id]: { ...state[plan.id], assigned_speed: event.target.value } }))}  className="tm-assignment tm-assignment-select"><option value=""></option>{["250","240","230","220","210","200","190","180","170","160","150","140","130","120","110","100","95","90","85","80","75","70","65","60","55","50"].map((value) => <option key={value} value={value}>{value}</option>)}</select></span>
                  
                  <button type="button" aria-label="Enviar asignaciones" className="tm-check" onClick={() => { void commitStrip(plan); }}>✓</button>
                  <button type="button" aria-label="Reiniciar vuelo" className="tm-delete" disabled={pending} onClick={() => startTransition(async () => { const job = jobs.current.get(plan.id); if (job?.timer) window.clearTimeout(job.timer); jobs.current.delete(plan.id); setEdits(current => { const next = { ...current }; delete next[plan.id]; return next; }); const result = await resetFlightStripAssignments(plan.id); if (!result.ok) { setMessage(result.error ?? "No se pudo reiniciar la strip."); return; } setPlans(current => current.map(item => item.id === plan.id ? { ...item, ...result.fields } : item)); setAssignmentInputs(current => { const next = { ...current }; delete next[plan.id]; return next; }); setWpInputs(current => { const next = { ...current }; delete next[plan.id]; return next; }); setSsrInputs(current => ({ ...current, [plan.id]: "" })); })}>DEL</button>
                  <button type="button" aria-label="SSR asignado" className="tm-squawk-button">SQK</button>
                  <input aria-label="Ingresar SSR" placeholder="" value={ssrInputs[plan.id] ?? ""} onChange={(event) => setSsrInputs(current => ({ ...current, [plan.id]: event.target.value.replace(/[^0-7]/g, "").slice(0, 4) }))}  className="tm-assignment tm-ssr-input"/>
                  <button type="button" aria-label="Solicitar SSR" className="tm-req-ssr" onClick={() => requestSsr(plan)}>REQ SSR</button>
                  {job?.error ? <span role="alert" className="tm-error">{job.error}</span> : job && Object.keys(job.changes).length > 0 && <span role="status" className="tm-saving">{job.busy ? "Guardando…" : "Pendiente…"}</span>}
                </div>
              </article>;
            })}
          </div>}

      </section>
      <ScopeAtisDialogV2 controllerName={initialData.controllerName} embedded connectedOverride={Boolean(connectedPosition)} />
      </div>}
      {contextMenu && <div className="fixed inset-0 z-[90]" onClick={() => setContextMenu(null)}><div className="pfstrips-context-menu" style={{left:contextMenu.x,top:contextMenu.y}} onClick={(event) => event.stopPropagation()}><div className="border-b border-white/10 px-3 py-2 mono text-[11px] text-sky-200">{contextMenu.plan.callsign}</div><button type="button" onClick={() => setContextMenu(null)}>Asumir</button><button type="button" onClick={() => setContextMenu(null)}>Contact Me</button></div></div>}
      {showConnectionDialog && <PFStripsConnectDialog form={connectForm} setForm={setConnectForm} connected={Boolean(connectedPosition)} pending={pending} onConnect={()=>{const code=connectForm.callsign.trim().toUpperCase();if(!ATC_FREQUENCIES[code]||!callsignMatchesFacility(code,connectForm.facility))return;setSelectedPosition(code);startTransition(async()=>{const result=await connectFlightStripPosition(code, connectForm.facility);if(!result.ok){setMessage(result.error??"No se pudo conectar a la posición.");return;}const session=result.session as Position;setPositions(v=>[...v.filter(x=>x.controller_name.trim().toLowerCase()!==controllerKey),session]);setMessage("Conectado a "+session.position+".");setShowConnectionDialog(false);});}} onDisconnect={disconnectPosition} onClose={()=>setShowConnectionDialog(false)} />}
    </section>
  </main>;
}

function PFStripsConnectDialog({form,setForm,connected,pending,onConnect,onDisconnect,onClose}:{form:ConnectForm;setForm:React.Dispatch<React.SetStateAction<ConnectForm>>;connected:boolean;pending:boolean;onConnect:()=>void;onDisconnect:()=>void;onClose:()=>void}) {
  const callsign=form.callsign.trim().toUpperCase();
  const airport=callsign.split("_")[0] ?? "";
  const sectorName=ATC_SECTOR_NAMES[callsign] ?? "";
  const airportName=AIRPORT_NAMES[airport] ?? "";
  const placeName=sectorName || airportName;
  const info1=placeName && form.facility ? `${placeName} ${FACILITY_INFO[form.facility]}` : "";
  const info2=airport ? "Visítanos en https://pf24.vercel.app/" : "";
  const info3=airport ? (PDC_AIRPORTS.has(airport) ? `PDC/DCL ${airport}` : "PDC/DCL NO DISPONIBLE") : "";
  const facilityMatches=callsignMatchesFacility(callsign,form.facility);
  const valid=Boolean(callsign && ATC_FREQUENCIES[callsign] && form.facility && facilityMatches && !["NONE","S0"].includes(form.rating) && form.server.trim() && form.password.trim() && form.discordName.trim() && form.robloxName.trim() && info1 && info2 && info3);
  const patch=(key:keyof ConnectForm,value:string)=>setForm(v=>({...v,[key]:value}));
  const label="mb-2 grid grid-cols-[92px_minmax(0,1fr)] items-center gap-2 text-[10px] font-semibold tracking-wide text-slate-300";
  const field="h-8 min-w-0 w-full rounded-md border border-cyan-300/15 bg-[#020b18] px-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-300/60";
  const staticField="flex h-8 min-w-0 items-center overflow-hidden rounded-md border border-cyan-300/10 bg-[#020b18] px-2 font-mono text-[11px] text-cyan-100";
  const group="min-w-0 rounded-xl border border-white/10 bg-[#0a1728] p-3";
  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-3 sm:p-5" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}>
    <section className="pfstrips-connect-dialog w-full max-w-[720px] overflow-hidden rounded-xl border border-cyan-300/25 bg-[#071426] font-mono text-white shadow-[0_18px_60px_rgba(0,0,0,.65)]">
      <header className="flex items-center justify-between border-b border-cyan-300/15 bg-[#0b1d32] px-4 py-3">
        <div><p className="text-[9px] font-bold tracking-[.22em] text-cyan-300/70">PF24 · ATC NETWORK</p><h2 className="mt-1 text-sm font-bold tracking-wide text-slate-100">CONNECT DIALOG</h2></div>
        <button type="button" onClick={onClose} aria-label="Cerrar conexión" className="flex h-7 w-7 items-center justify-center rounded-md border border-white/10 bg-slate-950/60 text-lg text-slate-300 hover:border-cyan-300/30 hover:text-white">×</button>
      </header>
      <div className="grid gap-3 p-4 sm:grid-cols-2">
        <fieldset className={group}><legend className="px-2 text-[10px] font-bold tracking-[.2em] text-cyan-200">SERVER</legend>
          <label className={label}><span>Callsign</span><input list="pfstrips-callsigns" value={form.callsign} maxLength={20} autoComplete="off" onChange={e=>patch("callsign",e.target.value.toUpperCase())} className={field}/><datalist id="pfstrips-callsigns">{Object.keys(ATC_FREQUENCIES).sort().map(v=><option key={v} value={v}/>)}</datalist></label>
          <label className={label}><span>Facility</span><select value={form.facility} onChange={e=>patch("facility",e.target.value)} className={field}><option value=""></option>{FACILITY_LABELS.filter(v=>({S1:["DEL","GND"],S2:["DEL","GND","TWR"],S3:["DEL","GND","TWR","APP"],C1:["DEL","GND","TWR","APP","CTR"],C3:["DEL","GND","TWR","APP","CTR"],CI:["DEL","GND","TWR","APP","CTR"]} as Record<string,string[]>)[form.rating]?.includes(v.value)).map(v=><option key={v.value} value={v.value}>{v.label}</option>)}</select></label>
          <label className={label}><span>Rating</span><input value={form.rating} readOnly aria-readonly="true" tabIndex={-1} className={field+" cursor-default opacity-80"}/></label>
          <div className={label}><span>Server</span><div className={staticField}>AUTOMATIC</div></div>
        </fieldset>
        <fieldset className={group}><legend className="px-2 text-[10px] font-bold tracking-[.2em] text-cyan-200">PROFILE</legend>
          <label className={label}><span>Password</span><input type="password" value={form.password} onChange={e=>patch("password",e.target.value)} className={field}/></label>
          <label className={label}><span>DISCORD name</span><input value={form.discordName} onChange={e=>patch("discordName",e.target.value)} className={field}/></label>
          <label className={label}><span>ROBLOX name</span><input value={form.robloxName} onChange={e=>patch("robloxName",e.target.value)} className={field}/></label>
        </fieldset>
        <fieldset className={group+" sm:col-span-2"}><legend className="px-2 text-[10px] font-bold tracking-[.2em] text-cyan-200">INFORMATION</legend>
          <div className={label}><span>INFO line 1</span><div className={staticField}>{info1}</div></div>
          <div className={label}><span>INFO line 2</span><div className={staticField}>{info2}</div></div>
          <div className={label}><span>INFO line 3</span><div className={staticField}>{info3}</div></div>
          <label className={label+" mb-0"}><span>INFO line 4</span><input value={form.info4} onChange={e=>patch("info4",e.target.value)} className={field}/></label>
        </fieldset>
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-cyan-300/15 bg-[#081321] px-4 py-3">
        <div className="flex gap-2"><button type="button" onClick={onConnect} disabled={!valid||connected||pending} className="rounded-md border border-cyan-300/30 bg-cyan-300/10 px-4 py-2 text-[10px] font-bold tracking-wider text-cyan-100 hover:bg-cyan-300/20 disabled:opacity-35">CONNECT</button><button type="button" onClick={onDisconnect} disabled={!connected||pending} className="rounded-md border border-white/10 bg-slate-900/70 px-4 py-2 text-[10px] font-bold tracking-wider text-slate-300 hover:border-white/25 disabled:opacity-35">DISCONNECT</button></div>
        <button type="button" onClick={onClose} className="rounded-md border border-white/10 px-4 py-2 text-[10px] font-bold tracking-wider text-slate-400 hover:text-white">CLOSE</button>
      </footer>
    </section>
  </div>;
}
