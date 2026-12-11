// background.js - the only place that talks to the local Python server.
// The popup and the YouTube page ask this worker to make the request.
const API = "http://127.0.0.1:8000";

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== "api") return;

  (async () => {
    try {
      const res = await fetch(API + msg.path, {
        method: msg.method || "GET",
        headers: { "Content-Type": "application/json" },
        body: msg.body ? JSON.stringify(msg.body) : undefined,
      });
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch (e) { /* not JSON */ }
      if (!res.ok) throw new Error((data && data.detail) || res.statusText);
      sendResponse({ ok: true, data });
    } catch (err) {
      sendResponse({ ok: false, error: String(err.message || err) });
    }
  })();

  return true; // keep the channel open for the async response
});