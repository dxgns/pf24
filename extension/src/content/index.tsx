import styles from "./overlay.css?inline";

type ModuleKey = "traffic" | "atis" | "flightplans" | "controllers" | "alerts";
type ModuleState = Record<ModuleKey, boolean>;
const OVERLAY_VERSION = "0.1.4";
const defaults: ModuleState = { traffic: true, atis: true, flightplans: true, controllers: true, alerts: true };
const labels: Record<ModuleKey, string> = {
  traffic: "Live traffic",
  atis: "ATIS broadcasts",
  flightplans: "Flight plans",
  controllers: "Online controllers",
  alerts: "Notifications",
};

let visible = true;
let host: HTMLDivElement | null = null;
let panel: HTMLElement | null = null;
let modules: ModuleState = { ...defaults };
let position = { x: 24, y: 24 };

function saveState() {
  void chrome.storage.local.set({ pf24OverlayModules: modules, pf24OverlayPosition: position });
}

function applyVisibility() {
  if (host) host.style.display = visible ? "block" : "none";
}

chrome.runtime.onMessage.addListener((message: { type?: string }) => {
  if (message.type === "PF24_OVERLAY_TOGGLE") visible = !visible;
  else if (message.type === "PF24_OVERLAY_SHOW") visible = true;
  else return;
  applyVisibility();
});

function renderModules() {
  if (!panel) return;
  const grid = panel.querySelector<HTMLElement>(".module-grid");
  if (!grid) return;
  grid.innerHTML = (Object.keys(labels) as ModuleKey[]).map((key) => {
    const enabled = modules[key];
    return `<button type="button" class="module ${enabled ? "enabled" : ""}" data-module="${key}">
      <span class="module-dot"></span><span>${labels[key]}</span>
      <span class="module-state">${enabled ? "ON" : "OFF"}</span>
    </button>`;
  }).join("");
}

function mount() {
  if (document.getElementById("pf24-overlay-host")) return;
  host = document.createElement("div");
  host.id = "pf24-overlay-host";
  host.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = styles;
  shadow.appendChild(style);

  const root = document.createElement("div");
  root.id = "pf24-overlay-root";
  shadow.appendChild(root);
  const logoUrl = chrome.runtime.getURL("icon-128.png");
  root.innerHTML = `<section class="shell">
    <header class="topbar">
      <div class="identity"><img class="pf24-logo" src="${logoUrl}" alt="PF24"><span>PF24 <b>OVERLAY</b></span></div>
      <div class="top-actions"><span class="status-dot" title="Overlay activo"></span><button type="button" aria-label="Ocultar overlay">−</button></div>
    </header>
    <div class="body">
      <div class="intro"><div><span class="kicker">FLIGHT OPERATIONS</span><h1>Workspace</h1></div><span class="preview">PREVIEW</span></div>
      <div class="module-grid"></div>
      <div class="notice"><strong>Conexión PF24 pendiente</strong><span>La interfaz base está activa. La sincronización de tráfico, ATIS y cuenta PF24 se conectará en la siguiente fase.</span></div>
      <footer><span>PF24 SYSTEMS</span><span>${OVERLAY_VERSION} · DRAG TO MOVE</span></footer>
    </div>
  </section>`;
  panel = root.querySelector(".shell");
  renderModules();

  const shell = panel!;
  shell.style.left = `${position.x}px`;
  shell.style.top = `${position.y}px`;

  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest(".top-actions button")) {
      visible = false;
      applyVisibility();
      return;
    }
    const moduleButton = target.closest<HTMLButtonElement>("[data-module]");
    const key = moduleButton?.dataset.module as ModuleKey | undefined;
    if (key && key in modules) {
      modules[key] = !modules[key];
      renderModules();
      saveState();
    }
  });

  let drag: { x: number; y: number; originX: number; originY: number } | null = null;
  const header = root.querySelector<HTMLElement>(".topbar")!;
  header.addEventListener("pointerdown", (event) => {
    if ((event.target as HTMLElement).closest("button")) return;
    drag = { x: event.clientX, y: event.clientY, originX: position.x, originY: position.y };
    header.setPointerCapture(event.pointerId);
  });
  header.addEventListener("pointermove", (event) => {
    if (!drag) return;
    position = {
      x: Math.max(0, drag.originX + event.clientX - drag.x),
      y: Math.max(0, drag.originY + event.clientY - drag.y),
    };
    shell.style.left = `${position.x}px`;
    shell.style.top = `${position.y}px`;
  });
  header.addEventListener("pointerup", () => {
    if (!drag) return;
    drag = null;
    saveState();
  });
  header.addEventListener("pointercancel", () => { drag = null; });

  void chrome.storage.local.get(["pf24OverlayModules", "pf24OverlayPosition"]).then((stored) => {
    if (stored.pf24OverlayModules) modules = { ...defaults, ...stored.pf24OverlayModules };
    if (stored.pf24OverlayPosition) position = stored.pf24OverlayPosition as { x: number; y: number };
    renderModules();
    shell.style.left = `${position.x}px`;
    shell.style.top = `${position.y}px`;
  });
  applyVisibility();
}

mount();
