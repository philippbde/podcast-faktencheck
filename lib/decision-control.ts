import fs from "node:fs";
import path from "node:path";
import { decisionModes, spentToday } from "./decide";
import { QUESTIONS_VERSION, yes } from "./decision-questions";
import { DAILY_LIMIT_USD, taskIds, type Task } from "./decisions";
import { db, recordClaudeCall } from "./db";
import { LUNA } from "./models";
import { decide, type DecisionRequest } from "./openai-decisions";
import { saveSettings } from "./settings";

/**
 * Kontrolltest: Einmal im Monat und nach einem Wechsel von Modell oder Fragen laufen die festen Fälle aus dem Messlauf
 * erneut. Fällt die Trefferquote deutlich, geht eine aktive Aufgabe zurück auf „Beobachten“.
 */
export interface ControlSet {
  version: string;
  /** Trefferquote im Messlauf */
  baseline: Partial<Record<Task, number>>;
  cases: { task: Task; request: DecisionRequest; /** Name der Frage → erwartete Antwort */ expected: Record<string, boolean>; threshold: number }[];
}
export interface ControlState { at: string; key: string; accuracy: Partial<Record<Task, number>>; lowered: Task[] }

const STORE = "decisions_control";
const EVERY = 30 * 24 * 3600_000;
const MAX_DROP = 0.1;
const PARALLEL = 5;
const currentKey = `${LUNA}|${QUESTIONS_VERSION}`;

export function readControlSet(): ControlSet | null {
  try { return JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "messung", "kontrolle.json"), "utf8")); } catch { return null; }
}
export function controlState(): ControlState | null {
  const r = db().prepare("SELECT value FROM analytics_meta WHERE key = ?").get(STORE) as { value: string } | undefined;
  try { return r ? JSON.parse(r.value) : null; } catch { return null; }
}
export function controlDue(set: Pick<ControlSet, "version"> | null, last: ControlState | null, now = Date.now()): boolean {
  return set?.version === QUESTIONS_VERSION && (!last || last.key !== currentKey || now - Date.parse(last.at) > EVERY);
}

/** Aufgaben, deren Trefferquote seit dem Messlauf deutlich gefallen ist. */
export const fallen = (baseline: ControlSet["baseline"], now: ControlState["accuracy"]): Task[] =>
  taskIds.filter(t => baseline[t] !== undefined && now[t] !== undefined && baseline[t]! - now[t]! > MAX_DROP);

const g = globalThis as unknown as { __decisionControl?: { running: boolean; retryAt: number } };
const state = (g.__decisionControl ??= { running: false, retryAt: 0 });

export async function runControlIfDue() {
  if (state.running || state.retryAt > Date.now() || !Object.values(decisionModes()).some(m => m !== "off")) return;
  const set = readControlSet();
  if (!set || !controlDue(set, controlState())) return;
  state.running = true;
  state.retryAt = Date.now() + 3600_000;
  try {
    const hits: { task: Task; ok: boolean }[] = [];
    let asked = 0;
    for (let i = 0; i < set.cases.length && spentToday() < DAILY_LIMIT_USD; i += PARALLEL) {
      await Promise.all(set.cases.slice(i, i + PARALLEL).map(async ({ task, request, expected, threshold }) => {
        asked++;
        const startedAt = Date.now();
        try {
          const { answers, spend } = await decide(request);
          recordClaudeCall("", "Decisions", [spend], { startedAt, refs: { detail: "Kontrolltest" } });
          for (const [name, want] of Object.entries(expected)) {
            const p = yes(answers, name);
            if (p !== undefined) hits.push({ task, ok: (p >= threshold) === want });
          }
        } catch {}
      }));
    }
    const total = set.cases.reduce((n, c) => n + Object.keys(c.expected).length, 0);
    if (asked < set.cases.length || hits.length < total * 0.9) return; // zu lückenhaft, später erneut
    const accuracy: ControlState["accuracy"] = {};
    for (const task of taskIds) {
      const own = hits.filter(h => h.task === task);
      if (own.length) accuracy[task] = own.filter(h => h.ok).length / own.length;
    }
    const config = decisionModes();
    const lowered = fallen(set.baseline, accuracy).filter(t => config[t] === "on");
    if (lowered.length) saveSettings({ decisions: { ...config, ...Object.fromEntries(lowered.map(t => [t, "observe"])) } });
    db().prepare("INSERT OR REPLACE INTO analytics_meta (key,value) VALUES (?,?)")
      .run(STORE, JSON.stringify({ at: new Date().toISOString(), key: currentKey, accuracy, lowered } satisfies ControlState));
  } finally {
    state.running = false;
  }
}
