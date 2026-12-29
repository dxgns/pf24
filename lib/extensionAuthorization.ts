const COOKIE_NAME = "pf24_overlay_grant";
const GRANT_TTL_SECONDS = 90 * 24 * 60 * 60;

function encode(value: Uint8Array) {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decode(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
async function signingKey() {
  const secret = process.env.AUTH_SECRET?.trim() || process.env.NEXTAUTH_SECRET?.trim();
  if (!secret) throw new Error("AUTH_SECRET is not configured");
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
export async function createOverlayGrant(discordId: string) {
  const payload = encode(new TextEncoder().encode(JSON.stringify({
    sub: discordId,
    scope: "pf24-overlay",
    exp: Math.floor(Date.now() / 1000) + GRANT_TTL_SECONDS,
  })));
  const key = await signingKey();
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
  return payload + "." + encode(signature);
}
export async function verifyOverlayGrant(token: string | undefined, discordId: string | null | undefined) {
  if (!token || !discordId) return false;
  try {
    const [payload, signature, extra] = token.split(".");
    if (!payload || !signature || extra) return false;
    const key = await signingKey();
    const valid = await crypto.subtle.verify("HMAC", key, decode(signature), new TextEncoder().encode(payload));
    if (!valid) return false;
    const value = JSON.parse(new TextDecoder().decode(decode(payload))) as { sub?: string; scope?: string; exp?: number };
    return value.sub === discordId && value.scope === "pf24-overlay" && typeof value.exp === "number" && value.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}
export const overlayGrantCookieName = COOKIE_NAME;
export const overlayGrantTtlSeconds = GRANT_TTL_SECONDS;
