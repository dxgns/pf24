chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "PF24_OVERLAY_GET_DATA" && message?.type !== "PF24_OVERLAY_OPERATION" && message?.type !== "PF24_OVERLAY_ATIS" && message?.type !== "PF24_OVERLAY_HOLD" && message?.type !== "PF24_OVERLAY_RUNWAY_SET") return;
  (async () => {
    const tabs = await chrome.tabs.query({ url: ["https://pf24.lat/*", "https://www.pf24.lat/*"] });
    if (!tabs.length) {
      await chrome.tabs.create({ url: "https://pf24.lat/overlay/authorize", active: true });
      sendResponse({ ok: false, error: "PF24_TAB_NOT_READY" });
      return;
    }
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        const result = await chrome.tabs.sendMessage(tab.id, message.type === "PF24_OVERLAY_GET_DATA" ? { type: "PF24_OVERLAY_FETCH_SCOPE" } : { type: message.type, payload: message.payload, planId: message.planId, airport: message.airport, runway: message.runway, field: message.field });
        if (result) { sendResponse(result); return; }
      } catch {
        try {
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["pf24-bridge.js"] });
          const result = await chrome.tabs.sendMessage(tab.id, message.type === "PF24_OVERLAY_GET_DATA" ? { type: "PF24_OVERLAY_FETCH_SCOPE" } : { type: message.type, payload: message.payload, planId: message.planId, airport: message.airport, runway: message.runway, field: message.field });
          if (result) { sendResponse(result); return; }
        } catch {}
      }
    }
    sendResponse({ ok: false, error: "PF24_TAB_NOT_READY" });
  })().catch(() => sendResponse({ ok: false, error: "PF24_BRIDGE_FAILED" }));
  return true;
});
