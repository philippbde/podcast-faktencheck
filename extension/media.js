// Läuft in allen anderen Seiten (auch in eingebetteten Playern) und steuert dort <audio>/<video>.
(() => {
  let last = null;
  let lastSent = 0;

  function all(root = document, out = []) {
    root.querySelectorAll("audio,video").forEach((m) => out.push(m));
    root.querySelectorAll("*").forEach((el) => el.shadowRoot && all(el.shadowRoot, out));
    return out;
  }
  function pick() {
    if (last && last.isConnected) return last;
    const list = all().filter((m) => m.currentSrc || m.src);
    list.sort((a, b) => Number(a.paused) - Number(b.paused) || b.currentTime - a.currentTime);
    return list[0] ?? null;
  }
  const state = (m) => ({
    playing: !m.paused && !m.ended,
    currentTime: m.currentTime,
    duration: Number.isFinite(m.duration) ? m.duration : null,
  });
  function report(m, force) {
    const now = Date.now();
    if (!force && now - lastSent < 3000) return;
    lastSent = now;
    try {
      chrome.runtime.sendMessage({ type: "media", state: state(m) }).catch(() => {});
    } catch {}
  }

  for (const ev of ["play", "playing", "pause", "timeupdate", "ended", "seeked"]) {
    document.addEventListener(
      ev,
      (e) => {
        const m = e.target;
        if (!(m instanceof HTMLMediaElement)) return;
        if (ev === "play" || ev === "playing" || !last) last = m;
        if (m === last) report(m, ev !== "timeupdate");
      },
      true,
    );
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!msg?.cmd) return false;
    const m = pick();
    if (!m) return false; // ein anderer Frame mit Player antwortet
    if (msg.cmd === "pause") m.pause();
    else if (msg.cmd === "play") m.play().catch(() => {});
    else if (msg.cmd === "seek") m.currentTime = Math.max(0, m.currentTime + (Number(msg.delta) || 0));
    last = m;
    reply({ ok: true, state: { ...state(m), playing: msg.cmd === "play" ? true : msg.cmd === "pause" ? false : state(m).playing } });
    report(m, true);
    return false;
  });
})();
