// Merkt sich den Tab mit der Podcast-Wiedergabe und leitet Befehle der App dorthin weiter.
const isApp = (url) => !!url && url.startsWith("http://localhost:3000");
let mediaTab = null; // { tabId, frameId, state }
const bridges = new Set();
const loaded = chrome.storage.session.get("mediaTab").then((v) => { mediaTab = v.mediaTab ?? null; });

function save() {
  chrome.storage.session.set({ mediaTab }).catch(() => {});
  for (const p of bridges) p.postMessage({ type: "media", media: mediaTab?.state ?? null });
}

async function target() {
  await loaded;
  if (mediaTab) {
    try {
      await chrome.tabs.get(mediaTab.tabId);
      return mediaTab;
    } catch {
      mediaTab = null;
    }
  }
  const tabs = await chrome.tabs.query({ audible: true });
  const t = tabs.find((x) => !isApp(x.url));
  return t ? { tabId: t.id, frameId: undefined, state: null } : null;
}

async function command(cmd, msg = {}) {
  const t = await target();
  if (!t) return { ok: false, error: "Kein Tab mit Podcast-Wiedergabe gefunden." };
  try {
    const opts = t.frameId !== undefined ? { frameId: t.frameId } : undefined;
    const r = await chrome.tabs.sendMessage(t.tabId, { cmd, delta: msg.delta }, opts);
    if (!r) return { ok: false, error: "Im Podcast-Tab wurde kein Player gefunden. Seite einmal neu laden." };
    if (mediaTab && mediaTab.tabId === t.tabId) {
      mediaTab.state = { ...mediaTab.state, ...r.state };
      save();
    }
    return r;
  } catch (e) {
    return { ok: false, error: "Der Podcast-Tab antwortet nicht. Seite einmal neu laden." };
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "bridge") return;
  bridges.add(port);
  port.recorder = false;
  port.onMessage.addListener(async (m) => {
    if (m.type === "recorder") port.recorder = !!m.active;
    else if (m.type === "cmd") port.postMessage({ type: "reply", id: m.id, result: await command(m.cmd, m) });
    else if (m.type === "ping") {
      await loaded;
      port.postMessage({ type: "hello", media: mediaTab?.state ?? null });
    }
  });
  port.onDisconnect.addListener(() => {
    bridges.delete(port);
    // Aufnahmefenster geschlossen oder neu geladen, während es mithörte: Podcast anhalten
    if (port.recorder) void command("pause");
  });
  loaded.then(() => port.postMessage({ type: "hello", media: mediaTab?.state ?? null }));
});

chrome.runtime.onMessage.addListener((m, sender) => {
  if (m?.type !== "media" || !sender.tab || isApp(sender.tab.url)) return;
  const same = mediaTab && mediaTab.tabId === sender.tab.id;
  if (!m.state.playing && !same && mediaTab) return;
  let site = "";
  try { site = new URL(sender.tab.url).hostname.replace(/^www\./, ""); } catch {}
  mediaTab = { tabId: sender.tab.id, frameId: sender.frameId, state: { ...m.state, title: sender.tab.title, url: sender.tab.url, site } };
  save();
});

chrome.tabs.onRemoved.addListener((id) => {
  if (mediaTab?.tabId === id) {
    mediaTab = null;
    save();
  }
});
