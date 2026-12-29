chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "PF24_OVERLAY_FETCH_SCOPE") return;
  fetch("/api/extension/scope", { credentials: "same-origin", cache: "no-store" })
    .then(async response => {
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "PF24_HTTP_" + response.status);
      sendResponse(payload);
    })
    .catch(error => sendResponse({ ok: false, error: String(error?.message || "PF24_CONNECTION_FAILED") }));
  return true;
});