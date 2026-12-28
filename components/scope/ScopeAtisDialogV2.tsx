"use client";

import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { supabase } from "@/lib/supabase";

type AirportConfig = { active: boolean; dep: string; arr: string; approach: string; remarks: string; transAlt: string; transLvl: string };
type ConfigMap = Record<string, AirportConfig>;
type LatestAtis = { info_letter: string; created_at: string; created_by: string | null };
type PublishedAtis = Record<string, { letter: string; createdBy: string }>;
type ActiveAtis = { airport: string; letter: string; metar: string; fullText: string; createdAt: string; createdBy: string };

const STORAGE_KEY = "pf24_scope_atis_configs_v1";
const HOUR_MS = 60 * 60 * 1000;
const MAX_PUBLISHED_ATIS = 5;
const RUNWAYS: Record<string, string[]> = {
  EGKK: ["26L", "08R"],
  EGHC: ["07", "25", "16", "34", "02", "20", "11", "29"],
  EGFF: ["12", "30"],
  EGLC: ["09", "27"],
  LCLK: ["22", "04"],
  LCPH: ["11", "29"],
  LPMA: ["05", "23"],
  MDPC: ["26", "27", "08", "09"],
  MDST: ["11", "29"],
  PAFA: ["02L", "20R", "02R", "20L"],
};
const COMBINED_RUNWAYS: Record<string, string[]> = {
  MDPC: ["08/09", "26/27"],
};

function metarSummary(raw: string) {
  const tokens = raw.replace(/^METAR\s+/i, "").replace(/^SPECI\s+/i, "").trim().split(/\s+/);
  const wind = tokens.find(token => /^(?:VRB|\d{3})\d{2,3}(?:G\d{2,3})?KT$/.test(token)) ?? "WIND N/A";
  const qnh = tokens.find(token => /^(?:Q\d{4}|A\d{4})$/.test(token)) ?? "QNH N/A";
  return { wind, qnh };
}
function emptyConfig(): AirportConfig {
  return { active: false, dep: "", arr: "", approach: "", remarks: "", transAlt: "", transLvl: "" };
}
function readConfigs(): ConfigMap {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") as ConfigMap;
  } catch {
    return {};
  }
}
function writeConfigs(value: ConfigMap) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
}
function nextLetter(letter?: string | null) {
  if (!letter || !/^[A-Z]$/.test(letter)) return "A";
  return letter === "Z" ? "A" : String.fromCharCode(letter.charCodeAt(0) + 1);
}
function previousLetter(letter?: string | null) {
  if (!letter || !/^[A-Z]$/.test(letter)) return "Z";
  return letter === "A" ? "Z" : String.fromCharCode(letter.charCodeAt(0) - 1);
}

function metarCore(raw: string) {
  return raw.replace(/^METAR\s+/i, "").replace(/^SPECI\s+/i, "").trim();
}
function buildText(airport: string, letter: string, metar: string, config: AirportConfig) {
  const transitionLevel = config.transLvl ? config.transLvl.padStart(3, "0") : "---";
  return `${airport} ATIS INFO ${letter}... ${metarCore(metar)}... AERONAVES ESPEREN APPR ${config.approach || "NO APPR"}... SALIDAS PISTA ${config.dep || "---"}... LLEGADAS PISTA ${config.arr || "---"}... TRANS ALT ${config.transAlt || "---"}FT TRANS LVL FL${transitionLevel}... XPDR MODO ALT EN TODAS LAS CALLES DE RODAJE Y PISTAS EN USO... NOTIFIQUE INFO ${letter} EN CONTACTO INICIAL${config.remarks ? ` ${config.remarks}` : ""}`;
}
async function latestAtis(airport: string): Promise<LatestAtis | null> {
  const { data } = await supabase
    .from("atis_messages")
    .select("info_letter,created_at,created_by")
    .eq("airport_icao", airport)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data as LatestAtis | null;
}
async function fetchMetar(airport: string) {
  const response = await fetch(`/api/scope/metar?station=${encodeURIComponent(airport)}`, { cache: "no-store" });
  const data = await response.json() as { raw?: string | null };
  if (!response.ok || !data.raw) throw new Error("METAR unavailable");
  return data.raw;
}
function scopeConnected() {
  const top = document.querySelector<HTMLElement>("main.fixed header > div:first-child");
  return Array.from(top?.querySelectorAll<HTMLButtonElement>("button") ?? [])
    .some((button) => button.textContent?.trim().toUpperCase() === "DISCONNECT");
}
async function publishedAtisAirports() {
  const { data } = await supabase.from("atis_messages").select("airport_icao");
  return new Set((data ?? []).map((row) => String(row.airport_icao || "").toUpperCase()).filter(Boolean));
}
async function canPublishAirport(airport: string, controllerName: string) {
  const latest = await latestAtis(airport);
  const owner = latest?.created_by?.trim() ?? "";
  if (owner && owner !== controllerName) return false;
  const published = await publishedAtisAirports();
  return published.has(airport) || published.size < MAX_PUBLISHED_ATIS;
}

export default function ScopeAtisDialogV2({ controllerName, embedded = false, connectedOverride = false }: { controllerName: string; embedded?: boolean; connectedOverride?: boolean }) {
  const airports = useMemo(() => Object.keys(RUNWAYS).sort(), []);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [connected, setConnected] = useState(false);
  const [airport, setAirport] = useState("MDPC");
  const [configs, setConfigs] = useState<ConfigMap>({});
  const [infoLetter, setInfoLetter] = useState("A");
  const [metar, setMetar] = useState("");
  const [busy, setBusy] = useState(false);
  const [published, setPublished] = useState<PublishedAtis>({});
  const [activeMessages, setActiveMessages] = useState<ActiveAtis[]>([]);
  const [expandedAtis, setExpandedAtis] = useState<string | null>(null);

  useEffect(() => {
    if (!expandedAtis) return;
    const dismiss = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-atis-summary]")) return;
      setExpandedAtis(null);
    };
    document.addEventListener("click", dismiss);
    return () => document.removeEventListener("click", dismiss);
  }, [expandedAtis]);
  const config = configs[airport] ?? emptyConfig();
  const runwayOptions = [...(RUNWAYS[airport] ?? []), ...(COMBINED_RUNWAYS[airport] ?? [])];
  const publishedCount = Object.keys(published).length;
  const airportPublished = published[airport] ?? null;
  const airportLockedByOther = Boolean(airportPublished?.createdBy && airportPublished.createdBy !== controllerName);
  const publicationLimitReached = publishedCount >= MAX_PUBLISHED_ATIS && !airportPublished;

  const refreshPublished = useCallback(async () => {
    const { data } = await supabase
      .from("atis_messages")
      .select("airport_icao,info_letter,created_at,created_by,full_text,metar")
      .order("created_at", { ascending: false });
    const map: PublishedAtis = {};
    const messages: ActiveAtis[] = [];
    for (const row of data ?? []) {
      const icao = String(row.airport_icao ?? "").toUpperCase();
      if (!icao || map[icao]) continue;
      map[icao] = { letter: String(row.info_letter ?? "A"), createdBy: String(row.created_by ?? "") };
      messages.push({ airport: icao, letter: String(row.info_letter ?? "A"), metar: String(row.metar ?? ""), fullText: String(row.full_text ?? ""), createdAt: String(row.created_at ?? ""), createdBy: String(row.created_by ?? "") });
    }
    setPublished(map);
    setActiveMessages(messages);
  }, []);

  const loadAirport = useCallback(async (icao: string) => {
    const latest = await latestAtis(icao);
    try {
      const raw = await fetchMetar(icao);
      const elapsed = latest ? Date.now() - new Date(latest.created_at).getTime() : Infinity;
      setInfoLetter(latest && elapsed < HOUR_MS ? latest.info_letter : nextLetter(latest?.info_letter));
      setMetar(raw);
    } catch {
      setInfoLetter(latest ? latest.info_letter : "A");
      setMetar("");
    }
  }, []);

  useEffect(() => {
    if (!embedded) { setHost(document.querySelector<HTMLElement>("main.fixed > section")); setConnected(scopeConnected()); } else { setConnected(connectedOverride); }
    setConfigs(readConfigs());
    void refreshPublished();

    const guardTopAtis = (event: MouseEvent) => {
      const button = event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>("button[data-pf24-top-atis='true']")
        : null;
      if (!button) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setConnected(scopeConnected());
      setOpen((value) => !value);
    };
    const syncConnection = () => window.setTimeout(() => setConnected(scopeConnected()), 0);
    if (!embedded) { window.addEventListener("click", guardTopAtis, true); document.addEventListener("click", syncConnection); }

    const channel = supabase
      .channel("scope-atis-v3")
      .on("postgres_changes", { event: "*", schema: "public", table: "atis_messages" }, () => void refreshPublished())
      .subscribe();

    return () => {
      window.removeEventListener("click", guardTopAtis, true);
      document.removeEventListener("click", syncConnection);
      void supabase.removeChannel(channel);
    };
  }, [refreshPublished, embedded, connectedOverride]);

  useEffect(() => { if (embedded) setConnected(connectedOverride); }, [embedded, connectedOverride]);

  useEffect(() => {
    if (open) void loadAirport(airport);
  }, [airport, loadAirport, open]);

  const patch = (value: Partial<AirportConfig>) => {
    setConfigs((current) => {
      const next = { ...current, [airport]: { ...(current[airport] ?? emptyConfig()), ...value } };
      writeConfigs(next);
      return next;
    });
  };

  const publishAutomatic = useCallback(async (icao: string, cfg: AirportConfig) => {
    if (!(embedded ? connected : scopeConnected()) || !cfg.active || !cfg.dep || !cfg.arr || !cfg.transAlt || !cfg.transLvl) return false;
    const latest = await latestAtis(icao);
    const owner = latest?.created_by?.trim() ?? "";
    if (owner && owner !== controllerName) return false;
    if (latest && Date.now() - new Date(latest.created_at).getTime() < HOUR_MS) return false;
    if (!(await canPublishAirport(icao, controllerName))) return false;

    const raw = await fetchMetar(icao);
    const letter = latest ? nextLetter(latest.info_letter) : "A";

    await supabase.from("atis_messages").delete().eq("airport_icao", icao).eq("created_by", controllerName);
    const { error } = await supabase.from("atis_messages").insert({
      airport_icao: icao,
      info_letter: letter,
      metar: raw,
      approach_primary: cfg.approach || "NO APPR",
      approach_optional: null,
      runway: `DEP ${cfg.dep} / ARR ${cfg.arr}`,
      extra_info: `[TRANS_ALT=${cfg.transAlt}][TRANS_LVL=${cfg.transLvl.padStart(3, "0")}]`,
      remarks: cfg.remarks || null,
      full_text: buildText(icao, letter, raw, cfg),
      created_by: controllerName,
    });
    if (error) throw error;
    await refreshPublished();
    return true;
  }, [controllerName, refreshPublished, embedded, connected]);

  useEffect(() => {
    if (!connected) return;
    const check = async () => {
      for (const [icao, cfg] of Object.entries(readConfigs())) {
        if (!RUNWAYS[icao]) continue;
        try {
          if (await publishAutomatic(icao, cfg) && icao === airport) await loadAirport(icao);
        } catch (error) {
          console.error("PF24 automatic ATIS update failed", icao, error);
        }
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 60_000);
    return () => window.clearInterval(timer);
  }, [airport, connected, loadAirport, publishAutomatic]);

  const setActive = async (active: boolean) => {
    if (airportLockedByOther && active) return;
    patch({ active });
    if (!active) {
      await supabase.from("atis_messages").delete().eq("airport_icao", airport).eq("created_by", controllerName);
      await refreshPublished();
    }
  };

  const send = async () => {
    if (!connected || !config.active || !config.dep || !config.arr || !config.transAlt || !config.transLvl) return;
    if (!(await canPublishAirport(airport, controllerName))) {
      await refreshPublished();
      return;
    }

    const latest = await latestAtis(airport);
    const owner = latest?.created_by?.trim() ?? "";
    if (owner && owner !== controllerName) {
      await refreshPublished();
      return;
    }

    try {
      setBusy(true);
      const raw = await fetchMetar(airport);
      const letter = infoLetter;

      await supabase.from("atis_messages").delete().eq("airport_icao", airport).eq("created_by", controllerName);
      const { error } = await supabase.from("atis_messages").insert({
        airport_icao: airport,
        info_letter: letter,
        metar: raw,
        approach_primary: config.approach || "NO APPR",
        approach_optional: null,
        runway: `DEP ${config.dep} / ARR ${config.arr}`,
        extra_info: `[TRANS_ALT=${config.transAlt}][TRANS_LVL=${config.transLvl.padStart(3, "0")}]`,
        remarks: config.remarks || null,
        full_text: buildText(airport, letter, raw, config),
        created_by: controllerName,
      });
      if (error) throw error;
      setMetar(raw);
      await refreshPublished();
      setOpen(false);
    } catch (error) {
      console.error("PF24 ATIS publish failed", error);
    } finally {
      setBusy(false);
    }
  };

  if (!embedded && (!host || !open)) return null;
  const preview = metar
    ? buildText(airport, infoLetter, metar, config)
    : `${airport} ATIS INFO ${infoLetter}... METAR NO DISPONIBLE`;

  const dialog = embedded ? (
<div className={`fixed left-1/2 top-1/2 z-[60] max-h-[calc(100vh-24px)] w-[min(760px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overflow-x-hidden border border-[#777] bg-[#555] font-[Arial,Tahoma,sans-serif] text-[12px] text-[#f4f4f4] shadow-[0_8px_32px_rgba(0,0,0,0.55)]`} data-pf24-atis-dialog="true">
      <div className="flex h-[24px] items-center justify-between border-b border-[#777] bg-[#696969] px-2">
        <span className="font-bold tracking-wide">PF24 · ATIS CONFIGURATION</span>
        <button type="button" onClick={() => setOpen(false)} aria-label="Cerrar ATIS" className="flex h-[18px] w-[22px] items-center justify-center border border-[#999] bg-[#555] font-bold hover:bg-[#444]">×</button>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-3 p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section className="min-w-0">
          <div className="mb-2 grid grid-cols-[1fr_1fr] gap-2">
            <div className="flex min-h-[34px] items-center justify-between border border-[#777] bg-[#4b4b4b] px-2">
              <span className="font-bold">ATIS ACTIVE</span>
              <button type="button" disabled={airportLockedByOther} onClick={() => void setActive(!config.active)} aria-pressed={config.active} className={`h-[20px] min-w-[54px] border border-[#999] px-2 font-bold disabled:opacity-40 ${config.active ? "bg-[#d6e7d2] text-[#172417]" : "bg-[#3c3c3c] text-[#ddd]"}`}>{config.active ? "ON" : "OFF"}</button>
            </div>
            <div className="flex min-h-[34px] items-center justify-between border border-[#777] bg-[#4b4b4b] px-2">
              <span className="font-bold">INFO LETTER</span>
              <div className="flex items-center gap-1">
                <button type="button" disabled={airportLockedByOther} onClick={() => setInfoLetter((value) => previousLetter(value))} className="h-[22px] w-[22px] border border-[#888] bg-[#333] disabled:opacity-40">−</button>
                <span className="flex h-[22px] min-w-[28px] items-center justify-center border border-[#999] bg-[#ececec] font-bold text-[#111]">{infoLetter}</span>
                <button type="button" disabled={airportLockedByOther} onClick={() => setInfoLetter((value) => nextLetter(value))} className="h-[22px] w-[22px] border border-[#888] bg-[#333] disabled:opacity-40">+</button>
              </div>
            </div>
          </div>

          <div className="space-y-[7px]">
            <Field label="AIRPORT">
              <select value={airport} onChange={(e) => setAirport(e.target.value)} className="h-[25px] w-full min-w-0 border border-[#777] bg-[#484848] px-2 text-[#fff] outline-none focus:border-[#bbb]">
                {airports.map((icao) => <option key={icao}>{icao}</option>)}
              </select>
            </Field>
            <Field label="RUNWAY DEP">
              <select disabled={airportLockedByOther} value={config.dep} onChange={(e) => patch({ dep: e.target.value })} className="h-[25px] w-full min-w-0 border border-[#777] bg-[#484848] px-2 text-[#fff] outline-none focus:border-[#bbb] disabled:opacity-50">
                <option value="" />{runwayOptions.map((value) => <option key={value}>{value}</option>)}
              </select>
            </Field>
            <Field label="RUNWAY ARR">
              <select disabled={airportLockedByOther} value={config.arr} onChange={(e) => patch({ arr: e.target.value })} className="h-[25px] w-full min-w-0 border border-[#777] bg-[#484848] px-2 text-[#fff] outline-none focus:border-[#bbb] disabled:opacity-50">
                <option value="" />{runwayOptions.map((value) => <option key={value}>{value}</option>)}
              </select>
            </Field>
            <Field label="APPROACH">
              <input disabled={airportLockedByOther} value={config.approach} maxLength={15} onChange={(e) => patch({ approach: e.target.value.toUpperCase().slice(0, 15) })} className="h-[25px] w-full min-w-0 border border-[#777] bg-[#484848] px-2 text-[#fff] uppercase outline-none focus:border-[#bbb] disabled:opacity-50" />
            </Field>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            <label className="grid gap-1 border border-[#777] bg-[#4b4b4b] p-2">
              <span className="font-bold">TRANS ALT (FT)</span>
              <input disabled={airportLockedByOther} value={config.transAlt ?? ""} maxLength={5} inputMode="numeric" onChange={(e) => patch({ transAlt: e.target.value.replace(/\D/g, "").slice(0, 5) })} className="h-[25px] w-full border border-[#777] bg-[#484848] px-2 text-center text-white outline-none focus:border-[#bbb] disabled:opacity-50" />
            </label>
            <label className="grid gap-1 border border-[#777] bg-[#4b4b4b] p-2">
              <span className="font-bold">TRANS LVL</span>
              <input disabled={airportLockedByOther} value={config.transLvl ?? ""} maxLength={3} inputMode="numeric" onChange={(e) => patch({ transLvl: e.target.value.replace(/\D/g, "").slice(0, 3) })} className="h-[25px] w-full border border-[#777] bg-[#484848] px-2 text-center text-white outline-none focus:border-[#bbb] disabled:opacity-50" />
            </label>
          </div>
        </section>

        <section className="flex min-w-0 flex-col">
          <div className="mb-1 flex h-[25px] items-center justify-between border border-[#777] bg-[#696969] px-2">
            <span className="font-bold">ATIS PREVIEW</span>
            <span className="font-mono text-[10px]"> {airport} · INFO {infoLetter}</span>
          </div>
          <div className="min-h-[142px] flex-1 overflow-y-auto border border-[#777] bg-[#3f3f3f] p-2 font-mono text-[11px] leading-[1.45] text-[#f2f2f2] [overflow-wrap:anywhere]">{preview}</div>
          <label className="mt-2 grid gap-1">
            <span className="font-bold">REMARKS</span>
            <textarea disabled={airportLockedByOther} value={config.remarks} maxLength={40} onChange={(e) => patch({ remarks: e.target.value.toUpperCase().slice(0, 40) })} className="h-[66px] w-full resize-none border border-[#777] bg-[#484848] p-2 text-white uppercase outline-none focus:border-[#bbb] disabled:opacity-50 [overflow-wrap:anywhere]" />
            <span className="text-right text-[10px] text-[#ccc]">{config.remarks.length}/40</span>
          </label>
        </section>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#777] bg-[#494949] px-3 py-2">
        <span className="text-[10px] text-[#ddd]">{airportLockedByOther ? "ATIS controlado por otro controlador." : !connected ? "Conecta una posición ATC para publicar." : publicationLimitReached ? "Límite de ATIS publicados alcanzado." : "Los cambios de configuración se guardan automáticamente."}</span>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setOpen(false)} className="h-[27px] border border-[#999] bg-[#3d3d3d] px-4 font-bold hover:bg-[#333]">CLOSE</button>
          {!airportLockedByOther && <button type="button" disabled={busy || !connected || !config.active || !config.dep || !config.arr || !config.transAlt || !config.transLvl || publicationLimitReached} onClick={() => void send()} className="h-[27px] border border-[#b8c9b3] bg-[#d6e7d2] px-5 font-bold text-[#172417] hover:bg-[#c7d9c2] disabled:opacity-40">{busy ? "PUBLISHING..." : "PUBLISH ATIS"}</button>}
        </div>
      </div>
    </div>
  ) : (
<div className={`${embedded ? "fixed" : "absolute"} left-1/2 top-1/2 z-[60] w-[min(620px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-hidden border border-[#777] bg-[#cecece] font-mono text-[12px] text-[#111] shadow-[0_0_0_1px_#111]`} data-pf24-atis-dialog="true">
      <div className="h-[25px] px-[5px] pt-[3px] text-[14px]">ATIS dialog</div>
      <div className="grid grid-cols-[305px_1fr] gap-[10px] px-[10px] pb-[12px]">
        <div>
          <div className="mb-[16px] flex items-center justify-between pt-[22px]">
            <label className="flex items-center gap-[8px] text-[16px]">
              <span>ATIS Active</span>
              <button
                type="button"
                disabled={airportLockedByOther}
                onClick={() => void setActive(!config.active)}
                className="relative h-[28px] w-[28px] overflow-hidden bg-[#efefef] disabled:opacity-40"
              >
                {config.active && <>
                  <span className="absolute left-[3px] top-[13px] h-[2px] w-[22px] rotate-45 bg-[#111]"/>
                  <span className="absolute left-[3px] top-[13px] h-[2px] w-[22px] -rotate-45 bg-[#111]"/>
                </>}
              </button>
            </label>
            <div className="flex items-center gap-[7px] text-[16px]">
              <span>ATIS Letter</span>
              <button
                type="button"
                disabled={airportLockedByOther}
                onClick={() => setInfoLetter((value) => previousLetter(value))}
                onContextMenu={(event) => { event.preventDefault(); if (!airportLockedByOther) setInfoLetter((value) => nextLetter(value)); }}
                title="Click izquierdo: letra anterior · Click derecho: letra siguiente"
                className="flex h-[28px] w-[28px] items-center justify-center bg-[#efefef] text-[24px] disabled:opacity-40"
              >{infoLetter}</button>
            </div>
          </div>

          <div className="space-y-[9px]">
            <Field label="Airport">
              <select value={airport} onChange={(e) => setAirport(e.target.value)} className="h-[23px] w-full bg-[#ececec] px-[4px] outline-none">
                {airports.map((icao) => <option key={icao}>{icao}</option>)}
              </select>
            </Field>
            <Field label="Runway DEP">
              <select disabled={airportLockedByOther} value={config.dep} onChange={(e) => patch({ dep: e.target.value })} className="h-[23px] w-full bg-[#ececec] px-[4px] outline-none disabled:opacity-60">
                <option value="" />{runwayOptions.map((value) => <option key={value}>{value}</option>)}
              </select>
            </Field>
            <Field label="Runway ARR">
              <select disabled={airportLockedByOther} value={config.arr} onChange={(e) => patch({ arr: e.target.value })} className="h-[23px] w-full bg-[#ececec] px-[4px] outline-none disabled:opacity-60">
                <option value="" />{runwayOptions.map((value) => <option key={value}>{value}</option>)}
              </select>
            </Field>
            <Field label="Appr Procedures">
              <input disabled={airportLockedByOther} value={config.approach} maxLength={15} onChange={(e) => patch({ approach: e.target.value.toUpperCase().slice(0, 15) })} className="h-[23px] w-full bg-[#ececec] px-[4px] uppercase outline-none disabled:opacity-60" />
            </Field>
          </div>

          <div className="mt-[22px] grid grid-cols-2 gap-[12px]">
            <label className="grid gap-[5px] text-center text-[16px]">
              <span>Trans Alt (ft)</span>
              <input disabled={airportLockedByOther} value={config.transAlt ?? ""} maxLength={5} inputMode="numeric" onChange={(e) => patch({ transAlt: e.target.value.replace(/\D/g, "").slice(0, 5) })} className="h-[25px] w-full bg-[#ececec] px-[4px] text-center text-[16px] disabled:opacity-60" />
            </label>
            <label className="grid gap-[5px] text-center text-[16px]">
              <span>Trans Lvl</span>
              <input disabled={airportLockedByOther} value={config.transLvl ?? ""} maxLength={3} inputMode="numeric" onChange={(e) => patch({ transLvl: e.target.value.replace(/\D/g, "").slice(0, 3) })} className="h-[25px] w-full bg-[#ececec] px-[4px] text-center text-[16px] disabled:opacity-60" />
            </label>
          </div>

          <div className={`mt-[45px] flex ${airportLockedByOther ? "justify-center" : "justify-around"}`}>
            <button type="button" onClick={() => setOpen(false)} className="bg-[#ececec] px-[14px] py-[7px] text-[16px]">Cancel</button>
            {!airportLockedByOther && <button
              type="button"
              disabled={busy || !connected || !config.active || !config.dep || !config.arr || !config.transAlt || !config.transLvl || publicationLimitReached}
              onClick={() => void send()}
              className="bg-[#ececec] px-[18px] py-[7px] text-[16px] disabled:opacity-40"
            >{busy ? "..." : "Send"}</button>}
          </div>
        </div>

        <div className="min-w-0 overflow-hidden">
          <div className="h-[215px] w-full overflow-y-auto overflow-x-hidden bg-[#f0f0f0] p-[8px] text-[11px] leading-[1.35] [overflow-wrap:anywhere]">{preview}</div>
          <div className="mt-[6px] text-[16px]">Remarks</div>
          <textarea
            disabled={airportLockedByOther}
            value={config.remarks}
            maxLength={40}
            onChange={(e) => patch({ remarks: e.target.value.toUpperCase().slice(0, 40) })}
            className="mt-[3px] h-[100px] w-full resize-none overflow-x-hidden bg-[#ececec] p-[5px] uppercase outline-none disabled:opacity-60 [overflow-wrap:anywhere]"
          />
        </div>
      </div>
    </div>
  );
  if (embedded) return (
    <aside className="pfstrips-atis-panel min-w-0 overflow-hidden rounded-xl border border-cyan-300/20 bg-[#071426] shadow-[0_8px_28px_rgba(0,0,0,.28)]">
      <div className="flex items-center justify-between gap-3 border-b border-cyan-300/15 bg-[#0b1d32] px-4 py-4">
        <div><p className="mono text-[10px] font-bold tracking-[0.2em] text-cyan-300/70">PF24 · WEATHER INFORMATION</p><h2 className="mt-1 font-mono text-lg font-bold tracking-wide text-slate-100">ATIS ACTIVOS</h2></div>
        <button type="button" onClick={() => setOpen(true)} className="rounded-md border border-cyan-300/25 bg-cyan-300/10 px-3 py-2 font-mono text-[10px] font-bold tracking-wide text-cyan-100 transition-colors hover:bg-cyan-300/20">GESTIONAR</button>
      </div>
      <div className="space-y-2 bg-[#050f1e] p-3">
        {activeMessages.length === 0 ? <p className="rounded-lg border border-cyan-300/10 bg-[#071426] px-3 py-8 text-center font-mono text-[11px] text-slate-500">NO ACTIVE ATIS BROADCASTS</p> : activeMessages.map((item) => {
          const summary = metarSummary(item.metar);
          const expanded = expandedAtis === item.airport;
          return <article key={item.airport} className="rounded-lg border border-cyan-300/15 bg-[#071426] p-3 shadow-[inset_0_1px_0_rgba(255,255,255,.025)]">
            <button type="button" data-atis-summary onClick={() => setExpandedAtis(current => current === item.airport ? null : item.airport)} aria-expanded={expanded} className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-left font-mono text-xs leading-relaxed text-slate-200 hover:text-white">
              <strong className="text-cyan-200">{item.letter}</strong><span className="text-slate-500">·</span><strong className="text-slate-100">{item.airport}</strong><span className="text-slate-500">·</span><span>{summary.wind}</span><span className="text-slate-500">·</span><span className="text-emerald-200">{summary.qnh}</span>
            </button>
            {expanded && <p className="mt-2 border-t border-white/10 pt-2 font-mono text-[11px] leading-relaxed text-slate-300 [overflow-wrap:anywhere]">{item.metar || "METAR no disponible."}</p>}
            <p className="mt-2 border-t border-white/5 pt-2 text-[10px] text-slate-500">{item.createdBy || "PF24"} · {item.createdAt ? new Date(item.createdAt).toISOString().slice(11,16) + "Z" : ""}</p>
          </article>;
        })}
      </div>
      {open && dialog}
    </aside>
  );
  return host ? createPortal(dialog, host) : null;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid grid-cols-[145px_1fr] items-center gap-[7px] text-[16px]"><span className="text-right">{label}</span>{children}</label>;
}
