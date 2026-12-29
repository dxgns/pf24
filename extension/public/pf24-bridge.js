function readRunwayState() {\n  try { return JSON.parse(localStorage.getItem("pf24_scope_runways_v2") || "{}"); }\n  catch { return {}; }\n}\n\nfunction readHeldPlanIds() {
  try {
    const value = JSON.parse(localStorage.getItem("pf24_scope_hold_traffic_v1") || "[]");
    return Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
  } catch {
    return [];
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "PF24_OVERLAY_FETCH_SCOPE") {
    fetch("/api/extension/scope", { credentials: "same-origin", cache: "no-store" })
      .then(async response => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "PF24_HTTP_" + response.status);
        payload.heldPlanIds = readHeldPlanIds();\n        payload.runwayState = readRunwayState();
        sendResponse(payload);
      })
      .catch(error => sendResponse({ ok: false, error: String(error?.message || "PF24_CONNECTION_FAILED") }));
    return true;
  }
  if (message?.type === "PF24_OVERLAY_RUNWAY_SET") {\n    const airport = String(message.airport || "").toUpperCase();\n    const runway = String(message.runway || "").toUpperCase();\n    const field = message.field;\n    const valid = { MDPC: ["26","27","08","09"], MDST: ["11","29"], MTCA: ["26","08"], MDCR: ["12","30"], MDAB: ["11","29"], LCLK: ["22","04"], LCPH: ["11","29"], LCRA: ["10","28"], PAFA: ["02L","20R","02R","20L"], EGHC: ["02","20","07","25","11","29","16","34"], EGFF: ["12","30"], EGLC: ["09","27"], EGKK: ["26L","08R"], LPMA: ["05","23"] };\n    if (!valid[airport]?.includes(runway) || !["active","dep","arr"].includes(field)) { sendResponse({ ok: false, error: "INVALID_RUNWAY" }); return false; }\n    const state = readRunwayState();\n    const key = airport + "-" + runway;\n    state[key] = { active: Boolean(state[key]?.active), dep: Boolean(state[key]?.dep), arr: Boolean(state[key]?.arr), [field]: !Boolean(state[key]?.[field]) };\n    localStorage.setItem("pf24_scope_runways_v2", JSON.stringify(state));\n    window.dispatchEvent(new CustomEvent("pf24-overlay-runway-state", { detail: state }));\n    sendResponse({ ok: true, runwayState: state });\n    return false;\n  }\n  if (message?.type === "PF24_OVERLAY_HOLD") {
    const ids = new Set(readHeldPlanIds());
    if (ids.has(message.planId)) ids.delete(message.planId);
    else ids.add(message.planId);
    const heldPlanIds = Array.from(ids);
    localStorage.setItem("pf24_scope_hold_traffic_v1", JSON.stringify(heldPlanIds));
    window.dispatchEvent(new CustomEvent("pf24-hold-sync"));
    sendResponse({ ok: true, heldPlanIds });
    return false;
  }
  if (message?.type === "PF24_OVERLAY_OPERATION" || message?.type === "PF24_OVERLAY_ATIS") {
    const endpoint = message.type === "PF24_OVERLAY_ATIS" ? "/api/extension/atis" : "/api/extension/operation";
    fetch(endpoint, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message.payload || {}),
    }).then(async response => {
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "PF24_HTTP_" + response.status);
      sendResponse(payload);
    }).catch(error => sendResponse({ ok: false, error: String(error?.message || "PF24_OPERATION_FAILED") }));
    return true;
  }
});
