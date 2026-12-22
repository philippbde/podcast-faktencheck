import { db } from "./db";
import { RESUME_GRACE, type Limit, type PauseScope } from "./subscription-limit";

const kinds = ["five_hour", "seven_day"] as const;
type Kind = typeof kinds[number];

interface Window {
  kind: Kind;
  utilization: number | null;
  resetsAt: number;
  status: string | null;
  observedAt: number;
}

const globalState = globalThis as typeof globalThis & { subscriptionCalls?: Map<symbol, string> };
const active = globalState.subscriptionCalls ??= new Map();

export function beginSubscriptionCall(stage: string) {
  const id = Symbol();
  active.set(id, stage);
  return () => { active.delete(id); };
}

export function observeSubscriptionLimits(value: unknown, now = Date.now()) {
  if (!value || typeof value !== "object") return;
  const info = value as Record<string, unknown>;
  const unified = info.unifiedWindows as Partial<Record<Kind, unknown>> | undefined;
  for (const kind of kinds) {
    const row = (unified?.[kind] ?? (info.rateLimitType === kind ? info : null)) as Record<string, unknown> | null;
    if (typeof row?.resetsAt !== "number" || !Number.isFinite(row.resetsAt)) continue;
    const resetsAt = row.resetsAt * 1000;
    if (resetsAt <= now) continue;
    const utilization = typeof row.utilization === "number" && Number.isFinite(row.utilization) && row.utilization >= 0 ? row.utilization : null;
    const status = typeof row.status === "string" ? row.status : null;
    try {
      db().prepare(`INSERT INTO subscription_windows VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(kind) DO UPDATE SET resets_at = excluded.resets_at, observed_at = excluded.observed_at,
          utilization = CASE WHEN excluded.resets_at = resets_at THEN coalesce(excluded.utilization, utilization) ELSE excluded.utilization END,
          status = CASE WHEN excluded.resets_at = resets_at THEN coalesce(excluded.status, status) ELSE excluded.status END
        WHERE excluded.observed_at >= observed_at AND excluded.resets_at >= resets_at`).run(kind, utilization, resetsAt, status, now);
    } catch (error) {
      console.warn("Claude-Abo: Limitstand konnte nicht gespeichert werden.", error);
    }
  }
}

export function subscriptionActivity(now = Date.now()) {
  const windows = db().prepare(`SELECT kind, utilization, resets_at AS resetsAt, status, observed_at AS observedAt
    FROM subscription_windows WHERE resets_at > ? ORDER BY kind`).all(now) as unknown as Window[];
  const byStage = db().prepare(`SELECT c.stage, count(DISTINCT c.id) AS calls, sum(p.tokens) AS tokens
    FROM ai_calls c JOIN ai_call_parts p ON p.call_id = c.id
    WHERE c.at >= ? AND p.via = 'Abo' AND p.service = 'Claude'
    GROUP BY c.stage ORDER BY tokens DESC, c.stage`).all(new Date(now - 86400_000).toISOString()) as unknown as { stage: string; calls: number; tokens: number }[];
  return { active: [...active.values()], windows, byStage };
}

// ---------------------------------------------------------------- Pause am Limit

export interface SubscriptionPause { until: number; resumeAt: number }

const applies = (scope: string, model?: string) => scope === "all" || (!!model && model.includes(scope));

/** Merkt sich das Ende der Sperre in der Datenbank, damit ein Neustart sie nicht vergisst. */
export function pauseSubscription(limit: Limit) {
  db().prepare(`INSERT INTO subscription_pause (scope, until) VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET until = max(until, excluded.until)`)
    .run(limit.scope, limit.until);
}

/** Pause des Abos für ein Modell; null = Anfragen sind möglich. */
export function subscriptionPause(model?: string, now = Date.now()): SubscriptionPause | null {
  const rows = db().prepare("SELECT scope, until FROM subscription_pause WHERE until > ?").all(now - RESUME_GRACE) as unknown as { scope: PauseScope; until: number }[];
  const until = Math.max(0, ...rows.filter(r => applies(r.scope, model)).map(r => r.until));
  return until ? { until, resumeAt: until + RESUME_GRACE } : null;
}

/** Ausdrücklicher neuer Versuch des Nutzers, etwa nach dem Zubuchen von Kontingent. */
export function clearSubscriptionPause() {
  db().prepare("DELETE FROM subscription_pause").run();
}
