import { EventEmitter } from "node:events";
import type { Op } from "./types";

const g = globalThis as unknown as { __bus?: EventEmitter };
const bus = (g.__bus ??= (() => {
  const e = new EventEmitter();
  e.setMaxListeners(100);
  return e;
})());

export function publish(sessionId: string, op: Op) {
  bus.emit(sessionId, op);
}

export function subscribe(sessionId: string, fn: (op: Op) => void) {
  bus.on(sessionId, fn);
  return () => bus.off(sessionId, fn);
}
