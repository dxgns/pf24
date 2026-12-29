import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { createOverlayGrant, overlayGrantCookieName, overlayGrantTtlSeconds } from "@/lib/extensionAuthorization";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return NextResponse.json({ ok: false, error: "INVALID_ORIGIN" }, { status: 403 });
  const session = await auth().catch(() => null);
  if (!session) return NextResponse.json({ ok: false, error: "AUTH_REQUIRED" }, { status: 401 });
  if (!session.user?.permissions?.canAccessATC || !session.user.discordId) {
    return NextResponse.json({ ok: false, error: "ATC_ACCESS_REQUIRED" }, { status: 403 });
  }
  let action: unknown;
  try { action = (await request.json()).action; } catch {
    return NextResponse.json({ ok: false, error: "INVALID_JSON" }, { status: 400 });
  }
  const response = NextResponse.json({ ok: true, authorized: action === "grant" });
  const options = {
    httpOnly: true,
    secure: true,
    sameSite: "lax" as const,
    path: "/",
  };
  if (action === "grant") {
    try {
      const token = await createOverlayGrant(session.user.discordId);
      response.cookies.set(overlayGrantCookieName, token, { ...options, maxAge: overlayGrantTtlSeconds });
      return response;
    } catch (error) {
      console.error("PF24 Overlay grant creation failed:", error);
      return NextResponse.json({ ok: false, error: "GRANT_CREATION_FAILED" }, { status: 503 });
    }
  }
  if (action === "revoke") {
    response.cookies.set(overlayGrantCookieName, "", { ...options, maxAge: 0, expires: new Date(0) });
    return response;
  }
  return NextResponse.json({ ok: false, error: "INVALID_ACTION" }, { status: 400 });
}
