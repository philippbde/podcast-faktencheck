"use client";
import { useEffect, useState } from "react";

/**
 * Verbindung zum Aufnahmefenster (public/aufnahme.html, per BroadcastChannel) und zur optionalen
 * Chrome-Erweiterung „Faktencheck – Podcast-Steuerung“ (extension/, per window.postMessage über bridge.js).
 */

export interface MediaState {
  playing: boolean;
  currentTime: number | null;
  duration: number | null;
  site?: string;
  title?: string;
  url?: string;
}

export interface RecorderStatus {
  sid: string;
  recording: boolean;
  connected: boolean;
  since: number;
  buffered: number;
  offline: boolean;
  error: string;
}

const CHANNEL = "faktencheck-aufnahme";

export function openRecorder(sid: string) {
  const url = `/aufnahme.html?session=${encodeURIComponent(sid)}`;
  const w = window.open("", `faktencheck-aufnahme-${sid}`, "popup,width=440,height=300");
  if (w && w.location.href === "about:blank") w.location.replace(url);
  w?.focus();
  return !!w;
}

export function stopRecorder(sid: string) {
  const bc = new BroadcastChannel(CHANNEL);
  bc.postMessage({ type: "stop", sid });
  bc.close();
}

/** Status des Aufnahmefensters dieser Folge; null, wenn keins offen ist. */
export function useRecorder(sid: string) {
  const [st, setSt] = useState<(RecorderStatus & { at: number }) | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const bc = new BroadcastChannel(CHANNEL);
    bc.onmessage = (e) => {
      const d = e.data;
      if (d?.type === "status" && d.sid === sid) setSt({ ...d, at: Date.now() });
    };
    bc.postMessage({ type: "ping", sid });
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      clearInterval(t);
      bc.close();
    };
  }, [sid]);
  // Fenster sendet jede Sekunde; bleibt das aus, ist es zu
  return st && Date.now() - st.at < 3500 ? st : null;
}

let seq = 0;
const pending = new Map<number, (r: unknown) => void>();
const listeners = new Set<(m: { ready: boolean; media: MediaState | null }) => void>();
let current: { ready: boolean; media: MediaState | null } = { ready: false, media: null };

function setup() {
  if (typeof window === "undefined" || (window as unknown as { __tabRemote?: boolean }).__tabRemote) return;
  (window as unknown as { __tabRemote?: boolean }).__tabRemote = true;
  window.addEventListener("message", (e) => {
    const d = e.data;
    if (e.source !== window || d?.source !== "faktencheck-ext") return;
    if (d.type === "hello" || d.type === "media") {
      current = { ready: true, media: d.media ?? current.media };
      listeners.forEach((l) => l(current));
    }
    if (d.type === "reply") {
      pending.get(d.id)?.(d.result);
      pending.delete(d.id);
    }
  });
  window.postMessage({ source: "faktencheck", type: "ping" }, window.location.origin);
}

/** Befehl an den Podcast-Tab. Liefert null, wenn die Erweiterung fehlt oder nicht antwortet. */
export function tabCommand(cmd: "play" | "pause" | "seek", delta?: number): Promise<{ ok: boolean; error?: string; state?: MediaState } | null> {
  setup();
  if (!current.ready) return Promise.resolve(null);
  const id = ++seq;
  return new Promise((res) => {
    pending.set(id, (r) => {
      const result = r as { ok: boolean; error?: string; state?: MediaState };
      if (result?.state) {
        current = { ...current, media: { ...(current.media ?? { currentTime: null, duration: null }), ...result.state } };
        listeners.forEach((l) => l(current));
      }
      res(result);
    });
    window.postMessage({ source: "faktencheck", type: "cmd", id, cmd, delta }, window.location.origin);
    setTimeout(() => {
      if (pending.delete(id)) res(null);
    }, 3000);
  });
}

/** Ist die Erweiterung da, und was spielt der Podcast-Tab gerade? */
export function useTabRemote() {
  const [v, setV] = useState(current);
  useEffect(() => {
    setup();
    listeners.add(setV);
    setV(current);
    return () => {
      listeners.delete(setV);
    };
  }, []);
  return v;
}
