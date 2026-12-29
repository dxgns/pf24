function readHeldPlanIds() {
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
        payload.heldPlanIds = readHeldPlanIds();
        sendResponse(payload);
      })
      .catch(error => sendResponse({ ok: false, error: String(error?.message || "PF24_CONNECTION_FAILED") }));
    return true;
  }
  if (message?.type === "PF24_OVERLAY_HOLD") {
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
