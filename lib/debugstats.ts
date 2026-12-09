/**
 * Messwerte für „Statistiken für Nerds“ (reine Diagnose, nur im Speicher, nach einem Neustart leer).
 * Liegt auf globalThis, damit Hot-Reload die Zähler nicht verliert.
 */

export interface CallTrace {
  at: number;
  purpose: string;
  models: string[];
  via: "API" | "Abo" | "API+Abo" | "–";
  ms: number | null;
  tokens: number;
  usd: number;
  searches: number;
  error?: string;
}

export interface AnalysisTrace {
  at: number;
  ms: number;
  segments: number;
  audioSec: number;
  error?: string;
}

interface SessionStats {
  audioChunks: number;
  audioBytes: number;
  calls: CallTrace[];
  analyses: AnalysisTrace[];
  ops: number;
  opTypes: Record<string, number>;
  interims: number;
}

const g = globalThis as unknown as { __debugStats?: Map<string, SessionStats>; __debugBoot?: number };
const stats = (g.__debugStats ??= new Map());
export const bootedAt = (g.__debugBoot ??= Date.now());

export function statsOf(sid: string): SessionStats {
  let s = stats.get(sid);
  if (!s) {
    s = { audioChunks: 0, audioBytes: 0, calls: [], analyses: [], ops: 0, opTypes: {}, interims: 0 };
    stats.set(sid, s);
  }
  return s;
}

const push = <T>(list: T[], x: T, max = 40) => {
  list.push(x);
  if (list.length > max) list.splice(0, list.length - max);
};

export function traceCall(sid: string, c: CallTrace) {
  push(statsOf(sid).calls, c);
}

export function traceAnalysis(sid: string, a: AnalysisTrace) {
  push(statsOf(sid).analyses, a, 20);
}

export function traceAudio(sid: string, bytes: number) {
  const s = statsOf(sid);
  s.audioChunks++;
  s.audioBytes += bytes;
}

export function traceOp(sid: string, type: string) {
  const s = statsOf(sid);
  if (type === "interim") {
    s.interims++;
    return;
  }
  s.ops++;
  s.opTypes[type] = (s.opTypes[type] ?? 0) + 1;
}
