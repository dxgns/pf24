import React from "react";
import { createRoot } from "react-dom/client";
import styles from "./overlay.css?inline";

type ModuleKey = "traffic" | "atis" | "flightplans" | "controllers" | "alerts";

// Register the runtime listener synchronously, before React mounts. This avoids
// the popup racing the component useEffect immediately after script injection.
let overlayVisible = true;
let applyVisibility: ((visible: boolean) => void) | null = null;
chrome.runtime.onMessage.addListener((message: { type?: string }) => {
  if (message.type === "PF24_OVERLAY_TOGGLE") overlayVisible = !overlayVisible;
  else if (message.type === "PF24_OVERLAY_SHOW") overlayVisible = true;
  else return;
  applyVisibility?.(overlayVisible);
});
type ModuleState = Record<ModuleKey, boolean>;
const defaults: ModuleState = { traffic: true, atis: true, flightplans: true, controllers: true, alerts: true };

function Overlay() {
  const [visible, setVisible] = React.useState(overlayVisible);
  const [modules, setModules] = React.useState<ModuleState>(defaults);
  const [position, setPosition] = React.useState({ x: 24, y: 24 });
  const [dragging, setDragging] = React.useState(false);
  const drag = React.useRef({ x: 0, y: 0, originX: 0, originY: 0 });

  React.useEffect(() => {
    chrome.storage.local.get(["pf24OverlayModules", "pf24OverlayPosition"]).then((stored) => {
      if (stored.pf24OverlayModules) setModules({ ...defaults, ...stored.pf24OverlayModules });
      if (stored.pf24OverlayPosition) setPosition(stored.pf24OverlayPosition as { x: number; y: number });
    });
  }, []);

  React.useEffect(() => {
    chrome.storage.local.set({ pf24OverlayModules: modules, pf24OverlayPosition: position });
  }, [modules, position]);

  React.useEffect(() => {
    const onMove = (event: PointerEvent) => {
      if (!dragging) return;
      setPosition({
        x: Math.max(0, drag.current.originX + event.clientX - drag.current.x),
        y: Math.max(0, drag.current.originY + event.clientY - drag.current.y),
      });
    };
    const onUp = () => setDragging(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => { window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp); };
  }, [dragging]);

  React.useEffect(() => {
    applyVisibility = setVisible;
    setVisible(overlayVisible);
    return () => { applyVisibility = null; };
  }, []);

  if (!visible) return null;

  const labels: Record<ModuleKey, string> = {
    traffic: "Live traffic", atis: "ATIS broadcasts", flightplans: "Flight plans",
    controllers: "Online controllers", alerts: "Notifications",
  };

  return (
    <section className="shell" style={{ left: position.x, top: position.y }}>
      <header className="topbar" onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest("button")) return;
        drag.current = { x: event.clientX, y: event.clientY, originX: position.x, originY: position.y };
        setDragging(true);
      }}>
        <div className="identity"><span className="mark">PF</span><span>PF24 <b>OVERLAY</b></span></div>
        <div className="top-actions"><span className="status-dot" title="Overlay activo" /><button aria-label="Ocultar overlay" onClick={() => setVisible(false)}>−</button></div>
      </header>
      <div className="body">
        <div className="intro"><div><span className="kicker">FLIGHT OPERATIONS</span><h1>Workspace</h1></div><span className="preview">PREVIEW</span></div>
        <div className="module-grid">
          {(Object.keys(labels) as ModuleKey[]).map((key) => (
            <button key={key} className={`module ${modules[key] ? "enabled" : ""}`} onClick={() => setModules((current) => ({ ...current, [key]: !current[key] }))}>
              <span className="module-dot" /><span>{labels[key]}</span><span className="module-state">{modules[key] ? "ON" : "OFF"}</span>
            </button>
          ))}
        </div>
        <div className="notice"><strong>Conexión PF24 pendiente</strong><span>La interfaz base está activa. La sincronización de tráfico, ATIS y cuenta PF24 se conectará en la siguiente fase.</span></div>
        <footer><span>PF24 SYSTEMS</span><span>0.1.0 · DRAG TO MOVE</span></footer>
      </div>
    </section>
  );
}

function mount() {
  const existing = document.getElementById("pf24-overlay-host");
  if (existing) return;
  const host = document.createElement("div");
  host.id = "pf24-overlay-host";
  host.style.position = "fixed";
  host.style.inset = "0";
  host.style.zIndex = "2147483647";
  host.style.pointerEvents = "none";
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = styles;
  shadow.appendChild(style);
  const root = document.createElement("div");
  root.id = "pf24-overlay-root";
  shadow.appendChild(root);
  createRoot(root).render(<Overlay />);
}

mount();