import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { overlayGrantCookieName, verifyOverlayGrant } from "@/lib/extensionAuthorization";
import { supabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const RUNWAYS: Record<string, string[]> = {
  EGKK: ["26L", "08R"], EGHC: ["07", "25", "16", "34", "02", "20", "11", "29"],
  EGFF: ["12", "30"], EGLC: ["09", "27"], LCLK: ["22", "04"], LCPH: ["11", "29"],
  LPMA: ["05", "23"], MDPC: ["26", "27", "08", "09"], MDST: ["11", "29"],
  PAFA: ["02L", "20R", "02R", "20L"],
};
const MAX_PUBLISHED = 5;
const HOUR = 60 * 60 * 1000;
function reply(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, private", Vary: "Cookie" } });
}
function nextLetter(value?: string | null) {
  const code = (value?.trim().toUpperCase().charCodeAt(0) ?? 64) + 1;
  return String.fromCharCode(code > 90 ? 65 : code);
}
function metarCore(raw: string) {
  return raw.replace(/^METAR\s+/i, "").replace(/^SPECI\s+/i, "").trim();
}
function buildText(airport: string, letter: string, metar: string, config: Record<string, string>) {
  const transitionLevel = config.transLvl.padStart(3, "0");
  return `${airport} ATIS INFO ${letter}... ${metarCore(metar)}... AERONAVES ESPEREN APPR ${config.approach || "NO APPR"}... SALIDAS PISTA ${config.dep}... LLEGADAS PISTA ${config.arr}... TRANS ALT ${config.transAlt}FT TRANS LVL FL${transitionLevel}... XPDR MODO ALT EN TODAS LAS CALLES DE RODAJE Y PISTAS EN USO... NOTIFIQUE INFO ${letter} EN CONTACTO INICIAL${config.remarks ? " " + config.remarks : ""}`;
}
export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ ok: false, error: "INVALID_ORIGIN" }, { status: 403 });
  const session = await auth().catch(() => null);
  if (!session) return reply(401, { ok: false, error: "AUTH_REQUIRED" });
  if (!session.user?.permissions?.canAccessATC || !session.user.name) return reply(403, { ok: false, error: "ATC_ACCESS_REQUIRED" });
  if (!(await verifyOverlayGrant(request.cookies.get(overlayGrantCookieName)?.value, session.user.discordId))) return reply(403, { ok: false, error: "OVERLAY_AUTHORIZATION_REQUIRED" });
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return reply(400, { ok: false, error: "INVALID_JSON" }); }
  const airport = typeof body.airport === "string" ? body.airport.toUpperCase().trim() : "";
  const action = body.action;
  if (!RUNWAYS[airport]) return reply(400, { ok: false, error: "INVALID_AIRPORT" });
  const { data: sessions, error: sessionError } = await supabase.from("atc_sessions").select("id,position,controller_name").eq("is_active", true).eq("controller_name", session.user.name);
  if (sessionError) return reply(503, { ok: false, error: "ATC_SESSION_UNAVAILABLE" });
  if (!sessions?.length) return reply(403, { ok: false, error: "ACTIVE_ATC_SESSION_REQUIRED" });

  const { data: existing, error: existingError } = await supabase.from("atis_messages").select("info_letter,created_at,created_by").eq("airport_icao", airport).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (existingError) return reply(503, { ok: false, error: "ATIS_LOOKUP_FAILED" });
  if (existing?.created_by && existing.created_by !== session.user.name) return reply(409, { ok: false, error: "ATIS_OWNED_BY_ANOTHER_CONTROLLER" });

  if (action === "DELETE") {
    const { error } = await supabase.from("atis_messages").delete().eq("airport_icao", airport).eq("created_by", session.user.name);
    if (error) return reply(503, { ok: false, error: "ATIS_DELETE_FAILED" });
    return reply(200, { ok: true, action, airport });
  }
  if (action !== "PUBLISH") return reply(400, { ok: false, error: "UNSUPPORTED_ACTION" });

  const config = body.config && typeof body.config === "object" ? body.config as Record<string, unknown> : {};
  const clean: Record<string, string> = {};
  for (const key of ["dep", "arr", "approach", "remarks", "transAlt", "transLvl"]) clean[key] = typeof config[key] === "string" ? String(config[key]).trim().slice(0, 120) : "";
  if (!clean.dep || !clean.arr || !clean.transAlt || !clean.transLvl) return reply(400, { ok: false, error: "ATIS_CONFIGURATION_INCOMPLETE" });
  if (![...RUNWAYS[airport]].includes(clean.dep) || ![...RUNWAYS[airport]].includes(clean.arr)) return reply(400, { ok: false, error: "INVALID_RUNWAY" });
  const { data: published, error: publishedError } = await supabase.from("atis_messages").select("airport_icao");
  if (publishedError) return reply(503, { ok: false, error: "ATIS_CAPACITY_CHECK_FAILED" });
  const airports = new Set((published ?? []).map(row => String(row.airport_icao).toUpperCase()));
  if (!airports.has(airport) && airports.size >= MAX_PUBLISHED) return reply(409, { ok: false, error: "ATIS_PUBLICATION_LIMIT" });

  let metar: string;
  try {
    const url = new URL("/api/scope/metar?station=" + encodeURIComponent(airport), request.url);
    const response = await fetch(url, { cache: "no-store" });
    const result = await response.json() as { raw?: string | null };
    if (!response.ok || !result.raw) throw new Error("METAR unavailable");
    metar = result.raw;
  } catch { return reply(503, { ok: false, error: "METAR_UNAVAILABLE" }); }

  const letter = nextLetter(existing?.info_letter);
  await supabase.from("atis_messages").delete().eq("airport_icao", airport).eq("created_by", session.user.name);
  const { error } = await supabase.from("atis_messages").insert({
    airport_icao: airport, info_letter: letter, metar,
    approach_primary: clean.approach || "NO APPR", approach_optional: null,
    runway: `DEP ${clean.dep} / ARR ${clean.arr}`,
    extra_info: `[TRANS_ALT=${clean.transAlt}][TRANS_LVL=${clean.transLvl.padStart(3, "0")}]`,
    remarks: clean.remarks || null, full_text: buildText(airport, letter, metar, clean),
    created_by: session.user.name,
  });
  if (error) return reply(503, { ok: false, error: "ATIS_PUBLISH_FAILED" });
  return reply(200, { ok: true, airport, letter, metar, fullText: buildText(airport, letter, metar, clean) });
}
