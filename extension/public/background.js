chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "PF24_OVERLAY_GET_DATA") return;
  (async () => {
    const tabs = await chrome.tabs.query({ url: ["https://pf24.lat/*", "https://www.pf24.lat/*"] });
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        const result = await chrome.tabs.sendMessage(tab.id, { type: "PF24_OVERLAY_FETCH_SCOPE" });
        if (result) { sendResponse(result); return; }
      } catch {}
    }
    sendResponse({ ok: false, error: "PF24_TAB_NOT_READY" });
  })();
  return true;
});