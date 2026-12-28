"use server";

import { auth } from "@/auth";
import { fetchPFBriefActiveFlightPlan } from "@/lib/projectFlight/api-v3";

export type PFBriefImportResult =
  | { ok: true; plan: Record<string, unknown> }
  | { ok: false; error: string };

export async function importActivePFBriefPlan(): Promise<PFBriefImportResult> {
  const session = await auth();
  if (!session) return { ok: false, error: "Debes iniciar sesión para importar desde PFBrief." };

  const username = session.user?.robloxUsername?.trim() ?? "";
  if (!username) {
    return { ok: false, error: "Primero debes vincular tu cuenta de Roblox en PF24." };
  }

  try {
    const plan = await fetchPFBriefActiveFlightPlan(username);
    if (!plan) {
      return { ok: false, error: `No se encontró un plan activo de PFBrief para @${username}.` };
    }
    return { ok: true, plan };
  } catch (error) {
    console.error("PF24 PFBrief import error:", error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : "No se pudo importar el plan desde PFBrief.",
    };
  }
}
