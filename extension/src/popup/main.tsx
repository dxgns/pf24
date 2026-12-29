import React from "react";
import { createRoot } from "react-dom/client";
import "./popup.css";

function Popup() {
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState("");

  async function toggleOverlay() {
    setBusy(true);
    setMessage("");
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error("No se pudo identificar la pestaña activa.");
      try {
        await chrome.tabs.sendMessage(tab.id, { type: "PF24_OVERLAY_TOGGLE" });
      } catch {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
        await chrome.tabs.sendMessage(tab.id, { type: "PF24_OVERLAY_SHOW" });
      }
      window.close();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setMessage(detail.includes("Cannot access") || detail.includes("extensions gallery")
        ? "Chrome bloquea la inyección en esta página protegida. Prueba en una pestaña normal (por ejemplo, pf24.lat)."
        : `No se pudo activar el overlay: ${detail}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="popup">
      <header className="brand">
        <img className="brand-logo" src="logo.png" alt="PF24" />
        <div><strong>PF24 Overlay</strong><span>Flight tools, anywhere.</span></div>
      </header>
      <div className="rule" />
      <p className="eyebrow">BROWSER OVERLAY</p>
      <h1>Tu espacio de trabajo,<br />sobre cualquier página.</h1>
      <p className="description">Activa la capa flotante para acceder a las herramientas de PF24 sin cambiar de pestaña.</p>
      <button onClick={toggleOverlay} disabled={busy}>{busy ? "Activando…" : "Activar overlay"} <span>↗</span></button>
      {message && <p className="error">{message}</p>}
      <footer><span>PF24</span><span>PREVIEW 0.1.0</span></footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Popup />);
