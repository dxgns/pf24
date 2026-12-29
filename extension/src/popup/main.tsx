import React from "react";
import { createRoot } from "react-dom/client";
import "./popup.css";

const CURRENT_VERSION = "0.1.4";
const UPDATE_INFO_URL = "https://raw.githubusercontent.com/dxgns/pf24/feature/pf24-overlay/extension/update.json";
const DOWNLOAD_PAGE = "https://github.com/dxgns/pf24/actions/workflows/pf24-overlay.yml";

function compareVersions(a: string, b: string) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function Popup() {
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState("");
  const [updateState, setUpdateState] = React.useState<"checking" | "current" | "available" | "error">("checking");
  const [latestVersion, setLatestVersion] = React.useState(CURRENT_VERSION);

  React.useEffect(() => {
    let active = true;
    fetch(UPDATE_INFO_URL, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("No se pudo consultar el servidor de actualizaciones.");
        return response.json() as Promise<{ version?: string }>;
      })
      .then((data) => {
        if (!active || !data.version) return;
        setLatestVersion(data.version);
        setUpdateState(compareVersions(data.version, CURRENT_VERSION) > 0 ? "available" : "current");
      })
      .catch(() => { if (active) setUpdateState("error"); });
    return () => { active = false; };
  }, []);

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

  function openUpdatePage() {
    void chrome.tabs.create({ url: DOWNLOAD_PAGE });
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
      <section className={`update-box ${updateState}`} aria-live="polite">
        <div className="update-copy">
          <strong>{updateState === "available" ? "Actualización disponible" : updateState === "checking" ? "Buscando actualizaciones…" : updateState === "error" ? "No se pudo comprobar" : "PF24 Overlay está actualizado"}</strong>
          <span>{updateState === "available" ? `Versión ${latestVersion} lista para descargar.` : updateState === "checking" ? "Comprobando la versión más reciente." : updateState === "error" ? "Comprueba tu conexión e inténtalo al abrir de nuevo." : `Versión actual ${CURRENT_VERSION}.`}</span>
        </div>
        {updateState === "available" && <button className="update-button" onClick={openUpdatePage}>Descargar actualización ↗</button>}
      </section>
      <footer><span>PF24</span><span>VERSION {CURRENT_VERSION}</span></footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Popup />);
