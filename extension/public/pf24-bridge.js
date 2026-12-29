function readHeldPlanIds() {\n  try {\n    const value = JSON.parse(localStorage.getItem("pf24_scope_hold_traffic_v1") || "[]");\n    return Array.isArray(value) ? value.filter(item => typeof item === "string") : [];\n  } catch { return []; }\n}\n\nchrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "PF24_OVERLAY_FETCH_SCOPE") {
    fetch("/api/extension/scope", { credentials: "same-origin", cache: "no-store" })
      .then(async response => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "PF24_HTTP_" + response.status);
        payload.heldPlanIds = readHeldPlanIds();\n        sendResponse(payload);
      })
      .catch(error => sendResponse({ ok: false, error: String(error?.message || "PF24_CONNECTION_FAILED") }));
    return true;
  }
  if (message?.type === "PF24_OVERLAY_HOLD") {\n    const ids = new Set(readHeldPlanIds());\n    if (ids.has(message.planId)) ids.delete(message.planId); else ids.add(message.planId);\n    const heldPlanIds = Array.from(ids);\n    localStorage.setItem("pf24_scope_hold_traffic_v1", JSON.stringify(heldPlanIds));\n    window.dispatchEvent(new CustomEvent("pf24-hold-sync"));\n    sendResponse({ ok: true, heldPlanIds });\n    return false;\n  }\n  if (message?.type === "PF24_OVERLAY_OPERATION" || message?.type === "PF24_OVERLAY_ATIS") {
    fetch(message.type === "PF24_OVERLAY_ATIS" ? "/api/extension/atis" : "/api/extension/operation", {
      method: "POST", credentials: "same-origin", cache: "no-store",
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