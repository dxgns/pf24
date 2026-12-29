import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { overlayGrantCookieName, verifyOverlayGrant } from "@/lib/extensionAuthorization";
import { supabase } from "@/lib/supabase";
import { ATC_FREQUENCIES } from "@/lib/atcFrequencies";
import type { ScopeFlightPlan } from "@/lib/scope/types";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function jsonError(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });
}

export async function GET(request: NextRequest) {
  let session;
  try {
    session = await auth();
  } catch (error) {
    console.error("PF24 Overlay auth error:", error);
    return jsonError(503, "AUTH_UNAVAILABLE");
  }

  if (!session) return jsonError(401, "AUTH_REQUIRED");
  if (!session.user?.permissions?.canAccessATC) return jsonError(403, "ATC_ACCESS_REQUIRED");
  if (!(await verifyOverlayGrant(request.cookies.get(overlayGrantCookieName)?.value, session.user.discordId))) return jsonError(403, "OVERLAY_AUTHORIZATION_REQUIRED");

  try {
    const [
      { data: plans, error: plansError },
      { data: sessions, error: sessionsError },
      { data: atis, error: atisError },
    ] = await Promise.all([
      supabase.from("flight_plans").select("*").neq("status", "FINISHED").order("created_at", { ascending: false }),
      supabase.from("atc_sessions").select("*").eq("is_active", true),
      supabase.from("atis_messages").select("*").order("created_at", { ascending: false }),
    ]);

    if (plansError) {
      console.error("PF24 Overlay flight plan bootstrap error:", plansError);
      return jsonError(503, "FLIGHT_PLANS_UNAVAILABLE");
    }
    if (sessionsError) {
      console.error("PF24 Overlay ATC bootstrap error:", sessionsError);
      return jsonError(503, "ATC_SESSIONS_UNAVAILABLE");
    }
    if (atisError) {
      console.error("PF24 Overlay ATIS bootstrap error:", atisError);
      return jsonError(503, "ATIS_UNAVAILABLE");
    }

    return NextResponse.json({
      ok: true,
      user: {
        name: session.user.name ?? "ATC",
        discordId: session.user.discordId ?? null,
        discordRoles: session.user.discordRoles ?? [],
        permissions: { canAccessATC: true },
      },
      flightPlans: (plans ?? []) as ScopeFlightPlan[],
      atcSessions: (sessions ?? []).map((entry) => ({ ...entry, frequency: ATC_FREQUENCIES[entry.position] ?? "---.---" })),
      atisMessages: atis ?? [],
      serverId: (process.env.PROJECT_FLIGHT_SERVER_ID ?? "2ykygVZiX5").trim(),
      generatedAt: new Date().toISOString(),
    }, {
      headers: {
        "Cache-Control": "no-store, private",
        "Vary": "Cookie",
      },
    });
  } catch (error) {
    console.error("PF24 Overlay bootstrap exception:", error);
    return jsonError(503, "SCOPE_DATA_UNAVAILABLE");
  }
}
