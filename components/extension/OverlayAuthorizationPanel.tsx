"use client";

import { useState } from "react";

export default function OverlayAuthorizationPanel({ initialAuthorized, canGrant }: { initialAuthorized: boolean; canGrant: boolean }) {
  const [authorized, setAuthorized] = useState(initialAuthorized);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function update(action: "grant" | "revoke") {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/extension/authorize", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || "No se pudo actualizar la autorización.");
      setAuthorized(action === "grant");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo actualizar la autorización.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="w-full max-w-lg rounded-xl border border-slate-700 bg-slate-900 p-6 text-slate-100 shadow-xl">
    <div className="mb-2 text-xs font-semibold tracking-[.18em] text-teal-300">PF24 · BROWSER EXTENSION</div>
    <h1 className="text-2xl font-semibold">Autorizar PF24 Overlay</h1>
    <p className="mt-3 text-sm leading-6 text-slate-300">
      PF24 Overlay podrá consultar tus datos de control aéreo y realizar operaciones ATC en nombre de tu sesión PF24.
      Solo funcionará mientras tu cuenta mantenga permisos de acceso ATC.
    </p>
    <div className="mt-5 rounded-lg border border-slate-700 bg-slate-950 p-3 text-sm">
      <div className="text-slate-400">Cuenta PF24</div>
      <div className="mt-1 font-medium">{authorized ? "PF24 Overlay autorizado" : "Todavía no autorizado"}</div>
    </div>
    {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
    <div className="mt-5 flex flex-wrap gap-3">
      {authorized
        ? <button type="button" disabled={busy} onClick={() => void update("revoke")} className="rounded-md border border-slate-600 px-4 py-2 text-sm hover:bg-slate-800 disabled:opacity-50">{busy ? "Procesando…" : "Revocar autorización"}</button>
        : canGrant ? <button type="button" disabled={busy} onClick={() => void update("grant")} className="rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold hover:bg-teal-600 disabled:opacity-50">{busy ? "Autorizando…" : "Autorizar PF24 Overlay"}</button> : <p className="text-sm text-amber-300">Tu cuenta no tiene permisos ATC para autorizar la extensión.</p>}
      <a href="/scope" className="rounded-md border border-slate-700 px-4 py-2 text-sm hover:bg-slate-800">Volver a PF24</a>
    </div>
  </section>;
}
