import { applyAndPublish, db, getSnapshot, recordClaudeCall } from "./db";
import type { CallRefs } from "./analytics";
import { DAILY_LIMIT_USD, readDecisionConfig, taskIds, type DecisionConfig, type DecisionMode, type Task } from "./decisions";
import { QUESTIONS_VERSION } from "./decision-questions";
import { decide, type Answer, type DecisionRequest } from "./openai-decisions";
import { getSettings, openaiKey } from "./settings";

/**
 * Bindeglied zwischen Pipeline und Decisions API: Zustand je Aufgabe, Tageslimit, Pause nach Fehlern, Buchung und
 * Protokoll (`decisions`). Ohne Antwort verhält sich die App wie ohne Decisions API.
 */

const g = globalThis as unknown as { __decisionFails?: { count: number; until: number } };
const fails = (g.__decisionFails ??= { count: 0, until: 0 });
const MAX_FAILS = 3;
const FAIL_PAUSE = 5 * 60_000;

export function decisionModes(): DecisionConfig {
  const st = getSettings();
  return readDecisionConfig(openaiKey(st) ? st.decisions : undefined);
}
export const modeOf = (task: Task): DecisionMode => decisionModes()[task];

/** Heute schon bezahlt, über alle Folgen und Aufgaben. */
export function spentToday(): number {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  const r = db().prepare("SELECT COALESCE(SUM(paid_usd),0) usd FROM ai_calls WHERE stage = 'Decisions' AND at >= ?").get(day.toISOString()) as { usd: number };
  return r.usd;
}

export interface Asked { answers: Map<string, Answer>; callId?: string; /** Kosten je Frage */ usd: number }

/** Stellt die Fragen höchstens drei Sekunden lang. undefined = keine Antwort, weiter wie ohne Decisions API. */
export async function ask(sid: string, asked: Task[], request: DecisionRequest, refs: CallRefs = {}): Promise<Asked | undefined> {
  if (!request.questions.length || fails.until > Date.now() || spentToday() >= DAILY_LIMIT_USD) return;
  const startedAt = Date.now();
  const trace = { startedAt, refs: { ...refs, detail: asked.join("+") } };
  try {
    const { answers, spend } = await decide(request);
    fails.count = 0;
    const callId = recordClaudeCall(sid, "Decisions", [spend], trace);
    const session = getSnapshot(sid)?.session;
    if (session && spend.tokensUsd) applyAndPublish(sid, { type: "session_meta", patch: { costUsd: session.costUsd + spend.tokensUsd } });
    return { answers, callId, usd: spend.tokensUsd / request.questions.length };
  } catch (error) {
    if (++fails.count >= MAX_FAILS) {
      fails.count = 0;
      fails.until = Date.now() + FAIL_PAUSE;
    }
    recordClaudeCall(sid, "Decisions", [], { ...trace, error });
    console.warn("[decisions] keine Antwort", error instanceof Error ? error.message : error);
  }
}

// ---------------------------------------------------------------- Protokoll

/** „sample“ = Stichprobe der Prüfauswahl, „control“ = Kontrollprüfung der Quellenabdeckung */
export type LogTask = Task | "sample" | "control";
export interface Decision {
  task: LogTask;
  claimId?: string | null;
  otherId?: string | null;
  probability?: number | null;
  threshold?: number | null;
  mode: DecisionMode;
  /** Hätte die App etwas anders gemacht (bei „Aktiv“: hat sie)? */
  would: boolean;
  usd?: number;
  callId?: string;
  detail?: unknown;
}

export function record(sid: string, rows: Decision[]) {
  const insert = db().prepare(`INSERT INTO decisions (session_id,at,call_id,task,claim_id,other_id,version,probability,threshold,mode,would,usd,detail)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const at = new Date().toISOString();
  for (const r of rows) insert.run(sid, at, r.callId ?? null, r.task, r.claimId ?? null, r.otherId ?? null, QUESTIONS_VERSION,
    r.probability ?? null, r.threshold ?? null, r.mode, r.would ? 1 : 0, r.usd ?? 0, r.detail === undefined ? null : JSON.stringify(r.detail));
}

/** Rohwerte der letzten Beobachtungen, Grundlage der Umrechnung (`calibrate`). */
export function selectionSamples(): { raw: number; worth: number }[] {
  return (db().prepare(`SELECT probability raw, json_extract(detail,'$.worth') worth FROM decisions
    WHERE task = 'selection' AND version = ? AND probability IS NOT NULL ORDER BY id DESC LIMIT 1000`).all(QUESTIONS_VERSION) as { raw: number; worth: number }[]);
}

/** Aussagen, die laut „Gemeinsam prüfen“ (aktiv) denselben Sachverhalt betreffen. */
export function partnersOf(sid: string, claimId: string): string[] {
  if (modeOf("together") !== "on") return [];
  const rows = db().prepare("SELECT claim_id a, other_id b FROM decisions WHERE session_id = ? AND task = 'together' AND mode = 'on' AND would = 1 AND (claim_id = ? OR other_id = ?)")
    .all(sid, claimId, claimId) as { a: string; b: string }[];
  return [...new Set(rows.map(r => r.a === claimId ? r.b : r.a))];
}

/** Gab es zu dieser Aussage schon eine Entscheidung mit Folgen? (Nachprüfung höchstens einmal je Aussage) */
export function actedOn(sid: string, task: LogTask, claimId: string): boolean {
  return !!db().prepare("SELECT 1 FROM decisions WHERE session_id = ? AND task = ? AND claim_id = ? AND mode = 'on' AND would = 1").get(sid, task, claimId);
}
export const countOf = (task: LogTask) => (db().prepare("SELECT count(*) n FROM decisions WHERE task = ?").get(task) as { n: number }).n;
export const sampledSlot = (sid: string, slot: number) =>
  !!db().prepare("SELECT 1 FROM decisions WHERE session_id = ? AND task = 'sample' AND json_extract(detail,'$.slot') = ?").get(sid, slot);

// ---------------------------------------------------------------- Übersicht für die Seite „Decisions“

export interface TaskReport { answers: number; would: number; usd: number; calls: number; failed: number; medianMs: number | null; slowMs: number | null; note?: string }

export function decisionReport(): { tasks: Record<Task, TaskReport>; spentToday: number; pausedUntil: number | null; hours: number; sample: { checked: number; problems: number } } {
  const d = db();
  const report = Object.fromEntries(taskIds.map(task => {
    const r = d.prepare("SELECT count(*) answers, COALESCE(sum(would),0) would, COALESCE(sum(usd),0) usd FROM decisions WHERE task = ?").get(task) as Pick<TaskReport, "answers" | "would" | "usd">;
    const calls = d.prepare("SELECT ok, duration_ms ms FROM ai_calls WHERE stage = 'Decisions' AND '+' || detail || '+' LIKE ?").all(`%+${task}+%`) as { ok: number; ms: number }[];
    const ms = calls.filter(c => c.ok).map(c => c.ms).sort((a, b) => a - b);
    const at = (share: number) => ms.length ? ms[Math.min(ms.length - 1, Math.floor(ms.length * share))] : null;
    return [task, { ...r, calls: calls.length, failed: calls.filter(c => !c.ok).length, medianMs: at(0.5), slowMs: at(0.95) }];
  })) as Record<Task, TaskReport>;
  const control = d.prepare("SELECT count(*) n, COALESCE(sum(would),0) other FROM decisions WHERE task = 'control'").get() as { n: number; other: number };
  if (control.n) report.coverage.note = `${control.n - control.other} von ${control.n} Kontrollprüfungen mit gleichem Urteil`;
  // Wo das Beobachten „keine Änderung“ sagte: Hat die trotzdem geschriebene Fassung die Beleglage geändert?
  const missed = d.prepare(`SELECT count(*) n FROM decisions x WHERE x.task = 'assessment' AND x.would = 1 AND x.mode = 'observe' AND
    (SELECT json_extract(e.before,'$.support') IS NOT json_extract(e.after,'$.support') FROM quality_events e
      WHERE e.session_id = x.session_id AND e.kind = 'assessment' AND e.target_id = json_extract(x.detail,'$.target') AND e.at >= x.at ORDER BY e.id LIMIT 1) = 1`).get() as { n: number };
  if (missed.n) report.assessment.note = `${missed.n} geänderte Beleglagen wären verpasst worden`;
  const hints = d.prepare("SELECT count(*) n, COALESCE(sum(1 - would),0) same FROM decisions WHERE task = 'shift' AND json_extract(detail,'$.hint') IS NOT NULL").get() as { n: number; same: number };
  if (hints.n) report.shift.note = `Eindeutig waren ${hints.n} Antworten, bei ${hints.same} davon entschied die Gliederung genauso`;
  // Wo das Beobachten „nichts zu tun“ sagte: Hat die trotzdem gelaufene Prüfung etwas geändert?
  const needed = d.prepare("SELECT count(*) n FROM decisions WHERE task = 'outline' AND would = 1 AND json_extract(detail,'$.changes') > 0").get() as { n: number };
  if (needed.n) report.outline.note = `${needed.n} davon hätten etwas geändert`;
  const sample = d.prepare(`SELECT count(*) checked, COALESCE(sum(c.verdict IN ('partly','misleading','false')),0) problems
    FROM decisions x JOIN claims c ON c.id = x.claim_id WHERE x.task = 'sample' AND c.checked_at IS NOT NULL`).get() as { checked: number; problems: number };
  const span = d.prepare(`SELECT COALESCE(sum(analyzed_until),0) / 3600.0 hours FROM sessions WHERE id IN (SELECT session_id FROM decisions)`).get() as { hours: number };
  return { tasks: report, spentToday: spentToday(), pausedUntil: fails.until > Date.now() ? fails.until : null, hours: span.hours,
    // Zeilen aus node:sqlite haben keinen Prototyp, die Seite kann sie so nicht an den Browser geben.
    sample: { ...sample } };
}
