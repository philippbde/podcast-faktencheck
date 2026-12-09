// Läuft auf localhost:3000 und verbindet die App-Seite mit der Erweiterung.
(() => {
  const ORIGIN = location.origin;
  let port = null;
  let recorder = false;
  const toPage = (m) => window.postMessage({ ...m, source: "faktencheck-ext" }, ORIGIN);

  function connect() {
    try {
      port = chrome.runtime.connect({ name: "bridge" });
    } catch {
      port = null; // Erweiterung neu geladen: Seite muss neu geladen werden
      return;
    }
    port.onMessage.addListener(toPage);
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(connect, 500);
    });
    if (recorder) port.postMessage({ type: "recorder", active: true });
  }
  connect();

  window.addEventListener("message", (e) => {
    if (e.source !== window || e.data?.source !== "faktencheck") return;
    if (e.data.type === "recorder") recorder = !!e.data.active;
    port?.postMessage(e.data);
  });
  // Hält den Hintergrunddienst wach, solange eine App-Seite offen ist
  setInterval(() => port?.postMessage({ type: "ping" }), 20000);
})();
