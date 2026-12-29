import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { overlayGrantCookieName, verifyOverlayGrant } from "@/lib/extensionAuthorization";
import { supabase } from "@/lib/supabase";
import { ATC_FREQUENCIES } from "@/lib/atcFrequencies";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function reply(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, private", Vary: "Cookie" } });
}

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ ok: false, error: "INVALID_ORIGIN" }, { status: 403 });
  const session = await auth().catch(() => null);
  if (!session) return reply(401, { ok: false, error: "AUTH_REQUIRED" });
  if (!session.user?.permissions?.canAccessATC) return reply(403, { ok: false, error: "ATC_ACCESS_REQUIRED" });
  if (!(await verifyOverlayGrant(request.cookies.get(overlayGrantCookieName)?.value, session.user.discordId))) return reply(403, { ok: false, error: "OVERLAY_AUTHORIZATION_REQUIRED" });

  let body: { action?: string; planId?: string; position?: string };
  try { body = await request.json(); } catch { return reply(400, { ok: false, error: "INVALID_JSON" }); }
  const action = body.action;
  const planId = typeof body.planId === "string" ? body.planId.trim() : "";
  const position = typeof body.position === "string" ? body.position.trim().toUpperCase() : "";
  if (!planId || planId.length > 128 || !/^[A-Z0-9_-]{2,20}_(DEL|GND|TWR|APP|CTR)$/.test(position)) {
    return reply(400, { ok: false, error: "INVALID_OPERATION" });
  }
  if (!["ASSUME", "FREE", "CONTACT_ME"].includes(action ?? "")) return reply(400, { ok: false, error: "UNSUPPORTED_OPERATION" });

  const { data: activeSession, error: sessionError } = await supabase
    .from("atc_sessions").select("id,controller_name,position").eq("position", position).eq("is_active", true).maybeSingle();
  if (sessionError) return reply(503, { ok: false, error: "ATC_SESSION_UNAVAILABLE" });
  if (!activeSession || !session.user?.name || activeSession.controller_name !== session.user.name) return reply(403, { ok: false, error: "OWN_ACTIVE_ATC_SESSION_REQUIRED" });

  const { data: plan, error: planError } = await supabase
    .from("flight_plans").select("id,callsign,created_by,assumed_by").eq("id", planId).maybeSingle();
  if (planError) return reply(503, { ok: false, error: "FLIGHT_PLAN_UNAVAILABLE" });
  if (!plan) return reply(404, { ok: false, error: "FLIGHT_PLAN_NOT_FOUND" });

  if (action === "ASSUME") {
    if (plan.assumed_by && plan.assumed_by.toUpperCase() !== position) return reply(409, { ok: false, error: "TRAFFIC_ALREADY_ASSUMED" });
    if (!plan.assumed_by) {
      const { data, error } = await supabase.from("flight_plans").update({ assumed_by: position, updated_at: new Date().toISOString() }).eq("id", planId).is("assumed_by", null).select("id,assumed_by").maybeSingle();
      if (error) return reply(503, { ok: false, error: "ASSUME_FAILED" });
      if (!data) return reply(409, { ok: false, error: "TRAFFIC_ALREADY_ASSUMED" });
    }
    return reply(200, { ok: true, action, planId, position });
  }

  if (action === "FREE") {
    if (plan.assumed_by?.toUpperCase() !== position) return reply(403, { ok: false, error: "TRAFFIC_NOT_OWNED_BY_SECTOR" });
    const { data, error } = await supabase.from("flight_plans").update({ assumed_by: null, updated_at: new Date().toISOString() }).eq("id", planId).eq("assumed_by", position).select("id").maybeSingle();
    if (error) return reply(503, { ok: false, error: "FREE_FAILED" });
    if (!data) return reply(409, { ok: false, error: "TRAFFIC_OWNERSHIP_CHANGED" });
    return reply(200, { ok: true, action, planId, position });
  }

  if (!plan.created_by) return reply(400, { ok: false, error: "PILOT_NOT_LINKED" });
  if (plan.assumed_by?.toUpperCase() !== position) return reply(403, { ok: false, error: "ASSUME_TRAFFIC_FIRST" });
  const frequency = ATC_FREQUENCIES[position];
  if (!frequency) return reply(400, { ok: false, error: "FREQUENCY_NOT_CONFIGURED" });
  const message = `Contacte ${position} en ${frequency}`;
  const { error } = await supabase.from("contact_messages").insert({
    flight_plan_id: planId,
    callsign: plan.callsign,
    pilot_id: plan.created_by,
    controller_position: position,
    frequency,
    message,
  });
  if (error) return reply(503, { ok: false, error: "CONTACT_ME_FAILED" });
  return reply(200, { ok: true, action, message });
}
