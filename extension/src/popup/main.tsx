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
    } catch {
      setMessage("Esta página no permite extensiones. Prueba en una página web normal.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="popup">
      <header className="brand">
        <div className="brand-mark">PF</div>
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