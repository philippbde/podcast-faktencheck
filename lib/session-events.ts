import type { Op, Snapshot } from "./types";

/** Zähler für „Statistiken für Nerds“ (nur im Browser, für die gerade offene Folge). */
export const sseStats = {
  sessionId: "",
  connects: 0,
  snapshots: 0,
  ops: 0,
  interims: 0,
  pings: 0,
  bytes: 0,
  lastEventAt: 0,
  connectedAt: 0,
  applyMs: 0,
  applyMax: 0,
  snapshotBytes: 0,
};

const clock = () => globalThis.performance?.now() ?? Date.now();

/** Recreate even closed or silent streams after a server restart. */
export function connectSessionEvents(sessionId: string, handlers: {
  snapshot(s: Snapshot): void;
  op(op: Op): void;
  connected(value: boolean): void;
}) {
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  let retryDelay = 1000;

  function retry() {
    clearTimeout(timer);
    source?.close();
    source = null;
    handlers.connected(false);
    if (stopped) return;
    timer = setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 10000);
  }

  function watch(timeout: number) {
    clearTimeout(timer);
    timer = setTimeout(retry, timeout);
  }

  function connect() {
    if (stopped) return;
    const es = new EventSource(`/api/sessions/${sessionId}/events`);
    source = es;
    if (sseStats.sessionId !== sessionId) Object.assign(sseStats, { sessionId, connects: 0, snapshots: 0, ops: 0, interims: 0, pings: 0, bytes: 0, applyMs: 0, applyMax: 0 });
    sseStats.connects++;
    // Opening the socket alone is not enough: wait for the initial snapshot.
    watch(15000);
    es.addEventListener("snapshot", (e) => {
      if (source !== es) return;
      const data = (e as MessageEvent).data as string;
      sseStats.snapshots++;
      sseStats.bytes += data.length;
      sseStats.snapshotBytes = data.length;
      sseStats.lastEventAt = sseStats.connectedAt = Date.now();
      handlers.snapshot(JSON.parse(data));
      retryDelay = 1000;
      handlers.connected(true);
      watch(60000);
    });
    es.addEventListener("op", (e) => {
      if (source !== es) return;
      const data = (e as MessageEvent).data as string;
      const op = JSON.parse(data) as Op;
      if (op.type === "interim") sseStats.interims++;
      else sseStats.ops++;
      sseStats.bytes += data.length;
      sseStats.lastEventAt = Date.now();
      const t0 = clock();
      handlers.op(op);
      const ms = clock() - t0;
      // gleitender Mittelwert der Verarbeitungszeit im Browser
      sseStats.applyMs = sseStats.applyMs ? sseStats.applyMs * 0.9 + ms * 0.1 : ms;
      sseStats.applyMax = Math.max(sseStats.applyMax, ms);
      watch(60000);
    });
    // The server sends a heartbeat every 25 seconds, also for completed sessions.
    es.addEventListener("ping", () => {
      sseStats.pings++;
      sseStats.lastEventAt = Date.now();
      if (source === es) watch(60000);
    });
    es.onerror = () => { if (source === es) retry(); };
  }

  handlers.connected(false);
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    source?.close();
    source = null;
  };
}
