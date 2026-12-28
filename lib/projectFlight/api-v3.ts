export const APIV3_URL = "https://apiv3.project-flight.com";

export type PFBriefApiError = {
  code?: string;
  message?: string;
};

export type PFBriefApiFlightPlan = Record<string, unknown>;

export async function fetchPFBriefActiveFlightPlan(username: string): Promise<PFBriefApiFlightPlan | null> {
  const normalizedUsername = username.trim().replace(/^@/, "");
  if (!normalizedUsername) {
    throw new Error("Tu cuenta de Roblox no está vinculada a PF24.");
  }

  const url = new URL("/flight-plans", APIV3_URL);
  url.searchParams.set("user", normalizedUsername);
  url.searchParams.set("active", "true");

  const response = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });

  const body: unknown = await response.json().catch(() => null);
  const root = body && typeof body === "object" ? body as Record<string, unknown> : null;
  const apiError = root?.error && typeof root.error === "object"
    ? root.error as PFBriefApiError
    : null;

  if (!response.ok) {
    if (response.status === 401) {
      throw new Error("Project Flight rechazó la solicitud. Es posible que PFBrief requiera una sesión autenticada.");
    }
    throw new Error(apiError?.message || `No se pudo consultar PFBrief (HTTP ${response.status}).`);
  }

  const rows = Array.isArray(root?.data)
    ? root.data
    : Array.isArray(body)
      ? body
      : [];

  const activePlan = rows.find((row): row is PFBriefApiFlightPlan => Boolean(row && typeof row === "object"));
  return activePlan ?? null;
}
