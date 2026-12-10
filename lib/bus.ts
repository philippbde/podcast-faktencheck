import { EventEmitter } from "node:events";
import type { Op } from "./types";
import { traceOp } from "./debugstats";

const g = globalThis as unknown as { __bus?: EventEmitter };
const bus = (g.__bus ??= (() => {
  const e = new EventEmitter();
  e.setMaxListeners(100);
  return e;
})());

export function publish(sessionId: string, op: Op) {
  traceOp(sessionId, op.type);
  bus.emit(sessionId, op);
}

export function subscribe(sessionId: string, fn: (op: Op) => void) {
  bus.on(sessionId, fn);
  return () => bus.off(sessionId, fn);
}

/** Wie viele Browser-Tabs diese Folge gerade per SSE verfolgen. */
export function listenerCount(sessionId: string) {
  return bus.listenerCount(sessionId);
}

/** Nach größeren Umbauten laden alle offenen Ansichten den ganzen Stand neu. */
export function publishResync(sessionId: string) {
  bus.emit(`resync:${sessionId}`);
}

export function subscribeResync(sessionId: string, fn: () => void) {
  bus.on(`resync:${sessionId}`, fn);
  return () => bus.off(`resync:${sessionId}`, fn);
}
