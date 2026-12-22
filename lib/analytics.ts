import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { baseModel, hasKnownPrice, listCost, SEARCH_USD } from "./prices";
import { QUALITY_LABELS } from "./analytics-labels";
import type { Spend } from "./claude";
import type { Op } from "./types";

/**
 * Analytics: append-only Protokolle für Claude-/Deepgram-Aufrufe (`ai_calls`, `ai_call_parts`) und
 * Qualitätssignale (`quality_events`), dazu normierte Kennzahlen als reine Lesefunktionen und die
 * Grundlage für eine eingefrorene Testmenge (`test_sets`, `test_set_items`, `gold_labels`).
 *
 * Alle Funktionen bekommen den DB-Handle übergeben (keine Abhängigkeit von lib/db.ts), damit sie sich
 * ohne Server testen lassen. Schreiben darf nie die Pipeline stören: Fehler werden nur gezählt.
 */

// ---------------------------------------------------------------- Schema

export const ANALYTICS_SCHEMA = `
CREATE TABLE IF NOT EXISTS ai_calls (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, session_title TEXT NOT NULL DEFAULT '', session_mode TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL, started_at TEXT, stage TEXT NOT NULL, service TEXT NOT NULL, route TEXT NOT NULL,
  main_model TEXT NOT NULL DEFAULT '', helper_models TEXT NOT NULL DEFAULT '[]',
  ok INTEGER NOT NULL DEFAULT 1, error TEXT,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
  tokens INTEGER NOT NULL DEFAULT 0, helper_tokens INTEGER NOT NULL DEFAULT 0,
  searches INTEGER NOT NULL DEFAULT 0, fetches INTEGER, turns INTEGER, minutes REAL NOT NULL DEFAULT 0,
  duration_ms INTEGER, duration_api_ms INTEGER,
  list_usd REAL, paid_usd REAL NOT NULL DEFAULT 0, cli_cost_usd REAL,
  claim_ids TEXT NOT NULL DEFAULT '[]', topic_id TEXT, research_group TEXT, span_from REAL, span_to REAL, detail TEXT,
  config TEXT NOT NULL DEFAULT '{}', config_key TEXT NOT NULL DEFAULT '', prompt_version TEXT NOT NULL DEFAULT '',
  prompt_chars INTEGER, system_chars INTEGER, prompt_hash TEXT,
  legacy INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ai_call_parts (
  call_id TEXT NOT NULL, seq INTEGER NOT NULL, via TEXT NOT NULL, service TEXT NOT NULL, model TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'main',
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
  tokens INTEGER NOT NULL DEFAULT 0, searches INTEGER NOT NULL DEFAULT 0, fetches INTEGER NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0,
  minutes REAL NOT NULL DEFAULT 0, list_usd REAL, paid_usd REAL NOT NULL DEFAULT 0, search_paid_usd REAL NOT NULL DEFAULT 0, cli_cost_usd REAL,
  PRIMARY KEY (call_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_calls_session ON ai_calls(session_id);
CREATE INDEX IF NOT EXISTS idx_calls_at ON ai_calls(at);
CREATE TABLE IF NOT EXISTS quality_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'ai', stage TEXT, call_id TEXT, claim_id TEXT, target_id TEXT, before TEXT, after TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_session ON quality_events(session_id, kind);
CREATE INDEX IF NOT EXISTS idx_events_claim ON quality_events(claim_id);
CREATE TABLE IF NOT EXISTS analytics_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS frozen_context (
  set_id TEXT NOT NULL, session_id TEXT NOT NULL, context TEXT NOT NULL, PRIMARY KEY(set_id,session_id)
);
CREATE TABLE IF NOT EXISTS test_sets (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, criteria TEXT NOT NULL, note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS test_set_items (
  set_id TEXT NOT NULL, item_id TEXT NOT NULL, session_id TEXT NOT NULL, session_title TEXT NOT NULL, session_mode TEXT NOT NULL,
  source_url TEXT, audio_url TEXT, start REAL NOT NULL, end REAL NOT NULL, segments TEXT NOT NULL, claims TEXT NOT NULL,
  transcript_hash TEXT NOT NULL, PRIMARY KEY (set_id, item_id)
);
CREATE TABLE IF NOT EXISTS gold_labels (
  id INTEGER PRIMARY KEY AUTOINCREMENT, set_id TEXT NOT NULL, item_id TEXT NOT NULL, claim_id TEXT, kind TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '', start REAL, quote TEXT, note TEXT NOT NULL DEFAULT '', author TEXT NOT NULL DEFAULT 'nutzer', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gold_set ON gold_labels(set_id, item_id);
DROP VIEW IF EXISTS usage_rows;
CREATE VIEW usage_rows AS
  SELECT c.id call_id, c.session_id, c.session_title, c.at, c.stage purpose, p.service service,
    p.model || CASE WHEN p.via = 'Abo' THEN ' (Abo)' ELSE '' END model, p.tokens quantity, 'Tokens' unit, p.paid_usd - p.search_paid_usd usd
  FROM ai_call_parts p JOIN ai_calls c ON c.id = p.call_id
  WHERE p.service <> 'Deepgram' AND (p.tokens > 0 OR p.paid_usd - p.search_paid_usd > 0)
  UNION ALL
  SELECT c.id, c.session_id, c.session_title, c.at, c.stage, 'Websuche',
    p.service || '-Websuche' || CASE WHEN p.via = 'Abo' THEN ' (Abo)' ELSE '' END, p.searches, 'Suchen', p.search_paid_usd
  FROM ai_call_parts p JOIN ai_calls c ON c.id = p.call_id
  WHERE p.service <> 'Deepgram' AND (p.searches > 0 OR p.search_paid_usd > 0)
  UNION ALL
  SELECT c.id, c.session_id, c.session_title, c.at, c.stage, p.service, p.model, p.minutes, 'Minuten', p.paid_usd
  FROM ai_call_parts p JOIN ai_calls c ON c.id = p.call_id
  WHERE p.service = 'Deepgram' AND (p.minutes > 0 OR p.paid_usd > 0);
`;

/** Legt die Tabellen an und übernimmt neue Zeilen der alten Tabelle `usage` (idempotent). */
export function migrateAnalytics(d: DatabaseSync) {
  d.exec(ANALYTICS_SCHEMA);
  migrateLegacyUsage(d);
}

// ---------------------------------------------------------------- Fehlerzähler und Auslöser

const g = globalThis as unknown as {
  __analyticsErrors?: { count: number; last?: string };
  __analyticsCause?: Cause[];
  __checkCalls?: Map<string, string>;
};
const errors = (g.__analyticsErrors ??= { count: 0 });
const causes = (g.__analyticsCause ??= []);
/** Faktcheck-Ergebnisse gehören zu diesem Aufruf (claim_id → call_id), bis ihr Urteil gebucht ist. */
const checkCalls = (g.__checkCalls ??= new Map());

export function analyticsErrors() {
  return { ...errors };
}

/** Protokollieren darf nie etwas anderes scheitern lassen. */
export function safely<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch (e) {
    errors.count++;
    errors.last = e instanceof Error ? e.message : String(e);
    return fallback;
  }
}

/** Wer oder was eine Änderung ausgelöst hat (gilt nur für den synchronen Ablauf innerhalb von withCause). */
export interface Cause {
  actor?: "ai" | "user" | "system";
  stage?: string;
  callId?: string;
  detail?: string;
}

export function withCause<T>(cause: Cause, fn: () => T): T {
  causes.push(cause);
  try {
    return fn();
  } finally {
    causes.pop();
  }
}

export function currentCause(): Cause {
  return Object.assign({}, ...causes);
}

// ---------------------------------------------------------------- Aufrufprotokoll

export interface CallRefs {
  claimIds?: string[];
  topicId?: string | null;
  researchGroup?: string | null;
  /** Abgedeckter Gesprächsausschnitt in Transkriptsekunden */
  spanFrom?: number;
  spanTo?: number;
  /** z. B. Modus eines Auftrags („finer“, „tidy“, „review“) */
  detail?: string;
}

export interface CallInput {
  sessionId: string;
  sessionTitle?: string;
  sessionMode?: string;
  stage: string;
  spends?: Spend[];
  startedAt?: number;
  endedAt?: number;
  error?: unknown;
  refs?: CallRefs;
  config?: Record<string, unknown>;
  configKey?: string;
  version?: string;
  /** Deepgram statt Claude */
  deepgram?: { model: string; minutes: number; usd: number };
}

interface PartRow {
  via: string;
  service: string;
  model: string;
  role: "main" | "helper";
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  tokens: number;
  searches: number;
  fetches: number;
  turns: number;
  minutes: number;
  list: number | null;
  paid: number;
  searchPaid: number;
  cliCost: number | null;
}

const viaOf = (s: Spend): "API" | "Abo" | "Lokal" => s.via ?? (s.model.endsWith("(Abo)") ? "Abo" : "API");

/** Ein Spend als Zeile des Aufrufprotokolls; der Listenpreis gilt für API und Abo gleich. */
export function partOf(s: Spend): PartRow {
  const via = viaOf(s);
  const model = baseModel(s.model);
  const split = s.input !== undefined && s.output !== undefined
    ? { input: s.input, output: s.output, cacheRead: s.cacheRead ?? 0, cacheWrite: s.cacheWrite ?? 0 }
    : null;
  const list = via === "Lokal" ? 0 : (s.service === "OpenAI" || s.service === "Google") && via === "API" ? s.tokensUsd + s.searchUsd : !hasKnownPrice(model) ? null : split ? listCost(model, split, s.searches) : via === "API" ? s.tokensUsd + s.searchUsd : null;
  return {
    via, service: s.service ?? "Claude", model, role: s.helper ? "helper" : "main",
    input: split?.input ?? null, output: split?.output ?? null, cacheRead: split?.cacheRead ?? null, cacheWrite: split?.cacheWrite ?? null,
    tokens: s.tokens, searches: s.searches, fetches: s.fetches ?? 0, turns: s.turns ?? 0, minutes: 0,
    list, paid: s.tokensUsd + s.searchUsd, searchPaid: s.searchUsd, cliCost: s.cliCostUsd ?? null,
  };
}

const sum = (xs: (number | null)[]) => xs.reduce<number>((n, x) => n + (x ?? 0), 0);
const sumOrNull = (xs: (number | null)[]) => (xs.length && xs.every((x) => x !== null) ? sum(xs) : null);

function routeOf(parts: PartRow[]) {
  if (parts.some(p => p.via === "Lokal")) return parts.every(p => p.via === "Lokal") ? "Lokal" : "Fallback";
  const abo = parts.some((p) => p.via === "Abo");
  const api = parts.some((p) => p.via === "API");
  return abo && api ? "Fallback" : abo ? "Abo" : api ? "API" : parts.some((p) => p.service === "Deepgram") ? "Deepgram" : "–";
}

function newCallId() {
  return `call_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const errorText = (e: unknown) => (e === undefined ? null : (e instanceof Error ? e.message : String(e)).slice(0, 300));

function insertCall(d: DatabaseSync, id: string, c: Record<string, SQLInputValue>, parts: PartRow[]) {
  const cols = Object.keys(c);
  d.prepare(`INSERT INTO ai_calls (id,${cols.join(",")}) VALUES (?${",?".repeat(cols.length)})`).run(id, ...cols.map((k) => c[k]));
  const ins = d.prepare(`INSERT INTO ai_call_parts (call_id,seq,via,service,model,role,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,tokens,searches,fetches,turns,minutes,list_usd,paid_usd,search_paid_usd,cli_cost_usd)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  parts.forEach((p, i) => ins.run(id, i, p.via, p.service, p.model, p.role, p.input, p.output, p.cacheRead, p.cacheWrite, p.tokens, p.searches, p.fetches, p.turns, p.minutes, p.list, p.paid, p.searchPaid, p.cliCost));
}

/** Schreibt einen Aufruf samt Teilen (je Modell und Weg) ins Protokoll und gibt seine ID zurück. */
export function recordCall(d: DatabaseSync, x: CallInput): string {
  const id = newCallId();
  const endedAt = x.endedAt ?? Date.now();
  const parts: PartRow[] = x.deepgram
    ? [{ via: "", service: "Deepgram", model: x.deepgram.model, role: "main", input: null, output: null, cacheRead: null, cacheWrite: null, tokens: 0, searches: 0, fetches: 0, turns: 0, minutes: x.deepgram.minutes, list: x.deepgram.usd, paid: x.deepgram.usd, searchPaid: 0, cliCost: null }]
    : (x.spends ?? []).map(partOf);
  const main = parts.filter((p) => p.role === "main");
  const helpers = [...new Set(parts.filter((p) => p.role === "helper").map((p) => p.model))];
  // Eckdaten der einzelnen Anfragen bzw. CLI-Läufe (bei mehreren Modellen eines Laufs nur einmal zählen)
  const requests = [...new Map((x.spends ?? []).filter((s) => s.request).map((s, i) => [s.request!.runId ?? `r${i}`, s.request!])).values()];
  const last = requests.at(-1);
  const observedMaxPromptTokens = Math.max(0, ...requests.map(r => r.observedMaxPromptTokens ?? 0));
  const known = (k: "input" | "output" | "cacheRead" | "cacheWrite") => sumOrNull(parts.filter((p) => p.service !== "Deepgram").map((p) => p[k]));
  const claudeParts = parts.filter((p) => p.service !== "Deepgram");
  const durationSum = requests.reduce((n, r) => n + (r.durationMs ?? 0), 0);
  const cliCosts = requests.map((r) => r.totalCostUsd).filter((v): v is number => typeof v === "number");
  const refs = x.refs ?? {};
  insertCall(d, id, {
    session_id: x.sessionId,
    session_title: x.sessionTitle ?? "",
    session_mode: x.sessionMode ?? "",
    at: new Date(endedAt).toISOString(),
    started_at: x.startedAt ? new Date(x.startedAt).toISOString() : null,
    stage: x.stage,
    service: x.deepgram ? "Deepgram" : main.at(-1)?.service ?? "Claude",
    route: routeOf(parts),
    main_model: main.at(-1)?.model ?? last?.model ?? "",
    helper_models: JSON.stringify(helpers),
    ok: x.error === undefined ? 1 : 0,
    error: errorText(x.error),
    input_tokens: claudeParts.length ? known("input") : null,
    output_tokens: claudeParts.length ? known("output") : null,
    cache_read_tokens: claudeParts.length ? known("cacheRead") : null,
    cache_write_tokens: claudeParts.length ? known("cacheWrite") : null,
    tokens: sum(parts.map((p) => p.tokens)),
    helper_tokens: sum(parts.filter((p) => p.role === "helper").map((p) => p.tokens)),
    searches: sum(parts.map((p) => p.searches)),
    fetches: x.deepgram ? null : sum(parts.map((p) => p.fetches)),
    turns: x.deepgram ? null : sum(parts.map((p) => p.turns)),
    minutes: sum(parts.map((p) => p.minutes)),
    duration_ms: x.startedAt ? Math.max(0, endedAt - x.startedAt) : durationSum || null,
    duration_api_ms: requests.some((r) => r.durationApiMs !== undefined) ? requests.reduce((n, r) => n + (r.durationApiMs ?? 0), 0) : null,
    list_usd: sumOrNull(parts.map((p) => p.list)) ?? (parts.length ? null : 0),
    paid_usd: sum(parts.map((p) => p.paid)),
    cli_cost_usd: cliCosts.length ? sum(cliCosts) : null,
    claim_ids: JSON.stringify(refs.claimIds ?? []),
    topic_id: refs.topicId ?? null,
    research_group: refs.researchGroup ?? null,
    span_from: refs.spanFrom ?? null,
    span_to: refs.spanTo ?? null,
    detail: refs.detail ?? null,
    config: JSON.stringify({
      ...x.config,
      attempt: (x.error as { attempt?: number } | undefined)?.attempt ?? x.spends?.at(-1)?.attempt,
      ...(last ? { requestedModel: last.model, effort: last.effort, maxTokens: last.maxTokens, maxTurns: last.maxTurns, tools: last.tools } : {}),
      ...(observedMaxPromptTokens ? { observedMaxPromptTokens } : {}),
      ...(requests.some(r => r.sourceCacheOffered) ? {
        sourceCacheOffered: requests.reduce((n, r) => n + (r.sourceCacheOffered ?? 0), 0),
        sourceCacheHits: requests.reduce((n, r) => n + (r.sourceCacheHits ?? 0), 0),
      } : {}),
    }),
    config_key: x.configKey ?? "",
    prompt_version: x.version ?? "",
    prompt_chars: requests.length ? Math.max(...requests.map((r) => r.promptChars ?? 0)) : null,
    system_chars: requests.length ? Math.max(...requests.map((r) => r.systemChars ?? 0)) : null,
    prompt_hash: last?.systemHash ?? null,
  }, parts);

  if (x.stage === "Faktencheck" && x.error === undefined) for (const c of refs.claimIds ?? []) checkCalls.set(c, id);
  if (x.stage === "Gliederung") {
    // Wiederholungen und Validierungsfehler der Gliederung (API: jede Anfrage ist ein Versuch)
    const attempts = parts.filter((p) => p.via === "API").length;
    if (attempts > 1) recordEvent(d, { sessionId: x.sessionId, kind: "outline_retry", stage: x.stage, callId: id, after: { attempts } });
    const msg = errorText(x.error);
    if (msg && /unvollständig|ungültig|Werkzeugaufruf|abgelehnt/i.test(msg)) recordEvent(d, { sessionId: x.sessionId, kind: "outline_invalid", stage: x.stage, callId: id, after: { message: msg } });
  }
  return id;
}

// ---------------------------------------------------------------- Ereignisprotokoll

export interface EventInput {
  sessionId: string;
  kind: string;
  actor?: "ai" | "user" | "system";
  stage?: string | null;
  callId?: string | null;
  claimId?: string | null;
  targetId?: string | null;
  before?: unknown;
  after?: unknown;
  at?: string;
}

export function recordEvent(d: DatabaseSync, e: EventInput) {
  const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
  d.prepare("INSERT INTO quality_events (session_id,at,kind,actor,stage,call_id,claim_id,target_id,before,after) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(e.sessionId, e.at ?? new Date().toISOString(), e.kind, e.actor ?? "ai", e.stage ?? null, e.callId ?? null, e.claimId ?? null, e.targetId ?? null, json(e.before), json(e.after));
}

/** Fertige Urteile (nicht offen, nicht ungeprüft). */
export const FINAL_VERDICTS = ["true", "partly", "misleading", "false", "unsupported"];
const FAILED_FRESH = "Prüfung fehlgeschlagen:";
const FAILED_RECHECK = "⚠ Die erneute Prüfung ist fehlgeschlagen";

type Row = Record<string, SQLInputValue>;
const clip = (s: unknown, n = 300) => (typeof s === "string" ? s.slice(0, n) : s);
const sourcesCount = (raw: unknown) => {
  try {
    const x = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(x) ? x.length : 0;
  } catch {
    return 0;
  }
};
const checkState = (r: { verdict?: unknown; confidence?: unknown; finding?: unknown; sources?: unknown }) => ({
  verdict: r.verdict, confidence: r.confidence ?? null, finding: clip(r.finding), sources: sourcesCount(r.sources),
});

/** Letzter fertiger Befund eines Fakts laut Ereignisprotokoll (überlebt die „offen“-Phase einer Neuprüfung). */
function lastVerdict(d: DatabaseSync, claimId: string): Record<string, unknown> | null {
  const r = d.prepare("SELECT kind, before, after FROM quality_events WHERE claim_id = ? AND kind IN ('verdict','recheck_started') ORDER BY id DESC LIMIT 1").get(claimId) as Row | undefined;
  if (!r) return null;
  const v = JSON.parse(String(r.kind === "verdict" ? r.after : r.before ?? "null"));
  return v && FINAL_VERDICTS.includes(v.verdict) ? v : null;
}

/**
 * Leitet aus einer Baum-Operation Qualitätsereignisse ab. Muss VOR dem Schreiben der Operation laufen,
 * weil es den bisherigen Wert aus der DB liest.
 */
export function opEvents(d: DatabaseSync, sid: string, op: Op) {
  const cause = currentCause();
  const ev = (e: Omit<EventInput, "sessionId">) => recordEvent(d, { stage: cause.stage, callId: cause.callId, actor: cause.actor ?? "ai", ...e, sessionId: sid });
  const claimRow = (id: string) => d.prepare("SELECT * FROM claims WHERE session_id = ? AND id = ?").get(sid, id) as Row | undefined;
  switch (op.type) {
    case "set_check": {
      const cur = claimRow(op.claimId);
      if (!cur) return;
      if (op.verdict === "pending") {
        if (FINAL_VERDICTS.includes(String(cur.verdict))) ev({ kind: "recheck_started", claimId: op.claimId, before: checkState(cur) });
        return;
      }
      if (op.reasoning.startsWith(FAILED_FRESH) || op.reasoning.includes(FAILED_RECHECK)) {
        checkCalls.delete(op.claimId);
        const msg = op.reasoning.startsWith(FAILED_FRESH) ? op.reasoning.slice(FAILED_FRESH.length).trim() : (/\(([^)]*)\)/.exec(op.reasoning.split(FAILED_RECHECK)[1] ?? "")?.[1] ?? "");
        ev({ kind: "check_failed", actor: "system", stage: "Faktencheck", claimId: op.claimId, before: lastVerdict(d, op.claimId), after: { verdict: op.verdict, message: clip(msg) } });
        return;
      }
      if (!FINAL_VERDICTS.includes(op.verdict)) return;
      // Ein zurückgelegter alter Befund (gleicher Prüfzeitpunkt) ist kein neues Urteil.
      if (op.checkedAt && op.checkedAt === cur.checked_at && cur.verdict === "pending") return;
      const callId = checkCalls.get(op.claimId) ?? cause.callId;
      checkCalls.delete(op.claimId);
      const before = FINAL_VERDICTS.includes(String(cur.verdict)) ? checkState(cur) : lastVerdict(d, op.claimId);
      ev({ kind: "verdict", stage: "Faktencheck", callId, claimId: op.claimId, before, after: checkState({ ...op, sources: op.sources }) });
      return;
    }
    case "update_claim": {
      const cur = claimRow(op.claimId);
      if (!cur || cur.text === op.text) return;
      ev({ kind: "claim_text", claimId: op.claimId, before: { text: cur.text, quote: clip(cur.quote, 600), checkworthiness: cur.checkworthiness }, after: { text: op.text, quote: clip(op.quote, 600), checkworthiness: op.checkworthiness } });
      return;
    }
    case "claim_note": {
      const cur = claimRow(op.claimId);
      if (!cur || (cur.user_note ?? "") === op.note) return;
      ev({ kind: "user_note", actor: "user", claimId: op.claimId, before: cur.user_note || null, after: op.note || null });
      return;
    }
    case "add_claim": {
      const c = op.claim;
      if (c.byUser) ev({ kind: "user_claim", actor: "user", claimId: c.id, after: { text: c.text, segmentId: c.segmentId, start: c.start, aspectId: c.aspectId } });
      else if (cause.stage && cause.stage !== "Gliederung") ev({ kind: "review_added", claimId: c.id, after: { text: c.text, aspectId: c.aspectId, researchGroup: c.researchGroup ?? null, start: c.start } });
      return;
    }
    case "set_segment_speaker": {
      const seg = d.prepare("SELECT speaker_id, manual_speaker_id FROM segments WHERE session_id = ? AND id = ?").get(sid, op.segmentId) as Row | undefined;
      ev({ kind: "user_speaker", actor: "user", targetId: op.segmentId, before: seg ? { speakerId: seg.speaker_id, manual: seg.manual_speaker_id ?? null } : null, after: { speakerId: op.speakerId } });
      return;
    }
    case "merge_speakers":
    case "unmerge_speaker":
    case "rename_speaker":
    case "segment_kind": {
      if (cause.actor !== "user") return;
      const target = op.type === "merge_speakers" ? op.into : op.id;
      const before = op.type === "rename_speaker" ? (d.prepare("SELECT name FROM speakers WHERE id = ?").get(op.id) as Row | undefined)?.name ?? null
        : op.type === "segment_kind" ? (d.prepare("SELECT kind, quoted FROM segments WHERE session_id = ? AND id = ?").get(sid, op.id) as Row | undefined) ?? null
          : null;
      const { type: _t, ...after } = op;
      ev({ kind: `user_${op.type}`, targetId: target, before, after });
      return;
    }
    case "topic_assessment": {
      const a = op.assessment;
      if (a.carried) return; // keine neue Fassung
      const cur = d.prepare("SELECT data FROM topic_assessments WHERE session_id = ? AND owner_id = ? AND research_group = ?").get(sid, a.ownerId, a.researchGroup ?? "") as Row | undefined;
      const short = (x: Record<string, unknown> | null) => x && { thesis: clip(x.thesis, 400), support: x.support ?? null, points: Array.isArray(x.points) ? x.points.length : 0, keyClaimIds: x.keyClaimIds ?? [] };
      let before: Record<string, unknown> | null = null;
      try { before = cur ? JSON.parse(String(cur.data)) : null; } catch {}
      ev({ kind: "assessment", stage: cause.stage ?? "Einordnung", targetId: `${a.ownerId}|${a.researchGroup ?? ""}`, before: short(before), after: short(a as unknown as Record<string, unknown>) });
      return;
    }
    case "session_meta": {
      if (cause.actor === "user" && op.patch.focus !== undefined) {
        const cur = d.prepare("SELECT focus FROM sessions WHERE id = ?").get(sid) as Row | undefined;
        if ((cur?.focus ?? "") !== op.patch.focus) ev({ kind: "user_focus", before: cur?.focus || null, after: op.patch.focus || null });
      }
      return;
    }
  }
}

/**
 * Vergleicht die gespeicherte Gliederung mit dem umgebauten Stand (Kontrollgang, Gewichtung, Aufträge)
 * und protokolliert umgehängte, zusammengeführte und neu gewichtete Fakten. Läuft vor dem Speichern.
 */
export function structureEvents(d: DatabaseSync, sid: string, next: { id: string; aspectId: string; researchGroup?: string; aside?: boolean }[], merges: { from: string; into: string }[] = []) {
  const cause = currentCause();
  const stage = cause.stage ?? "Umbau";
  const kept = new Map(next.map((c) => [c.id, c]));
  const rows = d.prepare("SELECT id, aspect_id, research_group, aside, text FROM claims WHERE session_id = ?").all(sid) as Row[];
  for (const r of rows) {
    const id = String(r.id);
    const base = { sessionId: sid, stage, callId: cause.callId, actor: cause.actor ?? "ai" as const, claimId: id };
    const n = kept.get(id);
    if (!n) {
      const m = merges.find((x) => x.from === id && kept.has(x.into)) ?? merges.find((x) => x.into === id && kept.has(x.from));
      const into = m ? (m.from === id ? m.into : m.from) : null;
      recordEvent(d, { ...base, kind: into ? "review_merged" : "review_removed", targetId: into, before: { text: clip(r.text), aspectId: r.aspect_id, researchGroup: r.research_group || null }, after: into ? { into } : null });
      continue;
    }
    if (n.aspectId !== r.aspect_id || (n.researchGroup ?? "") !== (r.research_group ?? "")) {
      recordEvent(d, { ...base, kind: "review_moved", before: { aspectId: r.aspect_id, researchGroup: r.research_group || null }, after: { aspectId: n.aspectId, researchGroup: n.researchGroup ?? null } });
    }
    if (!!n.aside !== !!r.aside) recordEvent(d, { ...base, kind: "review_aside", before: { aside: !!r.aside }, after: { aside: !!n.aside } });
  }
}

// ---------------------------------------------------------------- Übernahme der alten Tabelle `usage`

interface UsageRow {
  id: number;
  session_id: string;
  session_title: string;
  at: string;
  purpose: string;
  service: string;
  model: string;
  quantity: number;
  unit: string;
  usd: number;
}

/**
 * Bisherige `usage`-Zeilen verlustfrei ins Aufrufprotokoll übernehmen. Zeilen eines Aufrufs wurden mit
 * demselben Zeitstempel gebucht und werden wieder zu einem Aufruf gruppiert. Haiku-Zeilen neben
 * Sonnet/Opus im selben Abo-Aufruf (Faktencheck, Recherche) sind das Hilfsmodell der CLI. Die Tabelle
 * `usage` bleibt unverändert stehen.
 */
export function migrateLegacyUsage(d: DatabaseSync): number {
  const hasUsage = d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'usage'").get();
  if (!hasUsage) return 0;
  const done = Number((d.prepare("SELECT value FROM analytics_meta WHERE key = 'usage_migrated_through'").get() as Row | undefined)?.value ?? 0);
  const rows = d.prepare("SELECT * FROM usage WHERE id > ? ORDER BY id").all(done) as unknown as UsageRow[];
  if (!rows.length) return 0;
  const groups = new Map<string, UsageRow[]>();
  for (const r of rows) {
    const key = `${r.session_id}|${r.at}|${r.purpose}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const modes = new Map((d.prepare("SELECT id, mode FROM sessions").all() as Row[]).map((r) => [String(r.id), String(r.mode ?? "")]));
  d.exec("BEGIN IMMEDIATE");
  try {
    for (const list of groups.values()) {
      const first = list[0];
      const claude = list.filter((r) => r.service === "Claude");
      const aboModels = new Set(claude.filter((r) => r.model.endsWith("(Abo)")).map((r) => baseModel(r.model)));
      const strong = [...aboModels].find((m) => !/haiku/i.test(m));
      const anyAbo = aboModels.size > 0;
      const mainModel = baseModel((claude.find((r) => baseModel(r.model) === strong) ?? claude.find((r) => !/haiku/i.test(r.model)) ?? claude[0])?.model ?? "");
      const parts: PartRow[] = list.map((r) => {
        const empty = { input: null, output: null, cacheRead: null, cacheWrite: null, tokens: 0, searches: 0, fetches: 0, turns: 0, minutes: 0, searchPaid: 0, cliCost: null };
        if (r.service === "Deepgram") return { ...empty, via: "", service: "Deepgram", model: r.model, role: "main", minutes: r.quantity, list: r.usd, paid: r.usd };
        if (r.service === "Websuche") {
          // Ältere Abo-Aufrufe buchten ihre Suchen noch ohne „(Abo)“, aber mit 0 $.
          const via = r.model.endsWith("(Abo)") || (r.usd === 0 && anyAbo) ? "Abo" : "API";
          return { ...empty, via, service: "Claude", model: mainModel || "claude-websuche", role: "main", searches: r.quantity, list: r.quantity * SEARCH_USD, paid: r.usd, searchPaid: r.usd };
        }
        const via = r.model.endsWith("(Abo)") ? "Abo" : "API";
        const model = baseModel(r.model);
        const helper = via === "Abo" && /haiku/i.test(model) && !!strong && ["Faktencheck", "Recherche"].includes(r.purpose);
        return { ...empty, via, service: "Claude", model, role: helper ? "helper" : "main", tokens: r.quantity, list: via === "API" ? r.usd : null, paid: r.usd };
      });
      const main = parts.filter((p) => p.role === "main" && p.service !== "Deepgram");
      insertCall(d, `legacy_${first.id}`, {
        session_id: first.session_id, session_title: first.session_title, session_mode: modes.get(first.session_id) ?? "",
        at: first.at, stage: first.purpose, service: first.service === "Deepgram" ? "Deepgram" : "Claude", route: routeOf(parts),
        main_model: main.at(-1)?.model ?? (first.service === "Deepgram" ? first.model : ""),
        helper_models: JSON.stringify([...new Set(parts.filter((p) => p.role === "helper").map((p) => p.model))]),
        tokens: sum(parts.map((p) => p.tokens)), helper_tokens: sum(parts.filter((p) => p.role === "helper").map((p) => p.tokens)),
        searches: sum(parts.map((p) => p.searches)), minutes: sum(parts.map((p) => p.minutes)),
        list_usd: sumOrNull(parts.map((p) => p.list)), paid_usd: sum(parts.map((p) => p.paid)), legacy: 1,
      }, parts);
    }
    d.prepare("INSERT OR REPLACE INTO analytics_meta (key, value) VALUES ('usage_migrated_through', ?)").run(String(rows[rows.length - 1].id));
    d.exec("COMMIT");
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
  return rows.length;
}

// ---------------------------------------------------------------- Kennzahlen

export interface AnalyticsFilter {
  from?: string;
  to?: string;
  sessionId?: string;
  mode?: string;
  model?: string;
  route?: string;
  config?: string;
  version?: string;
  stage?: string;
}

const FILTER_KEYS: (keyof AnalyticsFilter)[] = ["from", "to", "sessionId", "mode", "model", "route", "config", "version", "stage"];

export function filterFromParams(p: URLSearchParams, prefix = ""): AnalyticsFilter {
  const f: AnalyticsFilter = {};
  for (const k of FILTER_KEYS) {
    const v = p.get(prefix + k);
    if (v) f[k] = v;
  }
  return f;
}

/** `to` als reines Datum schließt den ganzen Tag ein. */
const endOf = (to: string) => (/^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999Z` : to);

function callWhere(f: AnalyticsFilter, a = "c") {
  const w: string[] = [];
  const p: SQLInputValue[] = [];
  if (f.from) { w.push(`${a}.at >= ?`); p.push(f.from); }
  if (f.to) { w.push(`${a}.at <= ?`); p.push(endOf(f.to)); }
  if (f.sessionId) { w.push(`${a}.session_id = ?`); p.push(f.sessionId); }
  if (f.mode) { w.push(`${a}.session_mode = ?`); p.push(f.mode); }
  if (f.model) { w.push(`${a}.main_model = ?`); p.push(f.model); }
  if (f.route) { w.push(`${a}.route = ?`); p.push(f.route); }
  if (f.config) { w.push(`${a}.config_key = ?`); p.push(f.config); }
  if (f.version) { w.push(`${a}.prompt_version = ?`); p.push(f.version); }
  if (f.stage) { w.push(`${a}.stage = ?`); p.push(f.stage); }
  return { sql: w.length ? `WHERE ${w.join(" AND ")}` : "", params: p };
}

/** Sind Filter gesetzt, die nur über Aufrufe zuzuordnen sind (Modell, Weg, Konfiguration, Version)? */
const callOnly = (f: AnalyticsFilter) => !!(f.model || f.route || f.config || f.version || f.stage);

/** Gesprächsminuten: Vereinigung der von der Gliederung abgedeckten Abschnitte, sonst der analysierte Teil der Folge. */
function conversationHours(d: DatabaseSync, f: AnalyticsFilter): { hours: number; bySession: Map<string, number> } {
  const { sql, params } = callWhere({ ...f, model: undefined, route: undefined, config: undefined, version: undefined, stage: undefined });
  const spans = d.prepare(`SELECT c.session_id sid, c.span_from a, c.span_to b FROM ai_calls c ${sql ? sql + " AND" : "WHERE"} c.stage = 'Gliederung' AND c.span_from IS NOT NULL AND c.span_to IS NOT NULL`).all(...params) as Row[];
  const sessions = d.prepare(`SELECT DISTINCT c.session_id sid, s.analyzed_until au FROM ai_calls c LEFT JOIN sessions s ON s.id = c.session_id ${sql} ${sql ? "AND" : "WHERE"} c.service <> 'Deepgram'`).all(...params) as Row[];
  const by = new Map<string, number>();
  const per = new Map<string, [number, number][]>();
  for (const r of spans) per.set(String(r.sid), [...(per.get(String(r.sid)) ?? []), [Number(r.a), Number(r.b)]]);
  for (const r of sessions) {
    const sid = String(r.sid);
    const list = (per.get(sid) ?? []).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
    let secs = 0;
    let curA = -1, curB = -1;
    for (const [a, b] of list) {
      if (a > curB) { if (curB > curA) secs += curB - curA; curA = a; curB = b; }
      else curB = Math.max(curB, b);
    }
    if (curB > curA) secs += curB - curA;
    if (!list.length) secs = Number(r.au ?? 0);
    by.set(sid, secs / 3600);
  }
  return { hours: [...by.values()].reduce((n, h) => n + h, 0), bySession: by };
}

const per = (x: number | null, n: number) => (x === null || !n ? null : x / n);
const rate = (a: number, b: number) => (b ? a / b : null);

export interface StageMetrics {
  stage: string;
  calls: number;
  errors: number;
  errorRate: number | null;
  paidUsd: number;
  listUsd: number | null;
  listKnownCalls: number;
  cliCostUsd: number | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  helperTokens: number;
  cacheHitRate: number | null;
  searches: number;
  fetches: number;
  turns: number;
  avgMs: number | null;
  medianMs: number | null;
  aboCalls: number;
  apiCalls: number;
  fallbackCalls: number;
  listPerHour: number | null;
  paidPerHour: number | null;
  tokensPerHour: number | null;
}

function stageMetrics(rows: Row[], hours: number, stage: string): StageMetrics {
  const n = (k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const split = rows.filter((r) => r.input_tokens !== null && r.input_tokens !== undefined);
  const s = (k: string) => split.reduce((x, r) => x + Number(r[k] ?? 0), 0);
  const listKnown = rows.filter((r) => r.list_usd !== null && r.list_usd !== undefined);
  const listUsd = rows.length && listKnown.length ? listKnown.reduce((x, r) => x + Number(r.list_usd), 0) : rows.length ? null : 0;
  const ms = rows.map((r) => r.duration_ms).filter((v): v is number => typeof v === "number" && v > 0).sort((a, b) => a - b);
  const cli = rows.filter((r) => typeof r.cli_cost_usd === "number");
  const input = s("input_tokens"), cacheRead = s("cache_read_tokens"), cacheWrite = s("cache_write_tokens");
  const claude = rows.filter((r) => r.service !== "Deepgram");
  return {
    stage,
    calls: rows.length,
    errors: rows.filter((r) => !r.ok).length,
    errorRate: rate(rows.filter((r) => !r.ok).length, rows.length),
    paidUsd: n("paid_usd"),
    listUsd,
    listKnownCalls: listKnown.length,
    cliCostUsd: cli.length ? cli.reduce((x, r) => x + Number(r.cli_cost_usd), 0) : null,
    input,
    output: s("output_tokens"),
    cacheRead,
    cacheWrite,
    tokens: n("tokens"),
    helperTokens: n("helper_tokens"),
    cacheHitRate: rate(cacheRead, input + cacheRead + cacheWrite),
    searches: n("searches"),
    fetches: n("fetches"),
    turns: n("turns"),
    avgMs: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null,
    medianMs: ms.length ? ms[Math.floor(ms.length / 2)] : null,
    aboCalls: claude.filter((r) => r.route === "Abo").length,
    apiCalls: claude.filter((r) => r.route === "API").length,
    fallbackCalls: claude.filter((r) => r.route === "Fallback").length,
    listPerHour: per(listUsd, hours),
    paidPerHour: per(n("paid_usd"), hours),
    tokensPerHour: per(n("tokens"), hours),
  };
}

/** Ereignisarten mit Anzeigenamen (ohne Server-Abhängigkeiten, auch für die Oberfläche). */
export { QUALITY_LABELS as QUALITY_KINDS } from "./analytics-labels";

export function analyticsReport(d: DatabaseSync, f: AnalyticsFilter = {}) {
  const { sql, params } = callWhere(f);
  const rows = d.prepare(`SELECT * FROM ai_calls c ${sql} ORDER BY c.at`).all(...params) as Row[];
  const claudeRows = rows.filter((r) => r.service !== "Deepgram");
  const { hours, bySession: hoursBySession } = conversationHours(d, f);

  // Geprüfte Fakten: aktueller Stand der Fakten der betroffenen Folgen (Prüfzeitpunkt im Zeitraum)
  const sessionIds = [...new Set(rows.map((r) => String(r.session_id)))];
  const factWhere: string[] = [`c.verdict IN (${FINAL_VERDICTS.map(() => "?").join(",")})`];
  const factParams: SQLInputValue[] = [...FINAL_VERDICTS];
  if (f.from) { factWhere.push("c.checked_at >= ?"); factParams.push(f.from); }
  if (f.to) { factWhere.push("c.checked_at <= ?"); factParams.push(endOf(f.to)); }
  factWhere.push(`c.session_id IN (${sessionIds.map(() => "?").join(",") || "''"})`);
  factParams.push(...sessionIds);
  const facts = d.prepare(`SELECT c.session_id sid, c.verdict, c.sources FROM claims c WHERE ${factWhere.join(" AND ")}`).all(...factParams) as Row[];
  const checkedBySession = new Map<string, number>();
  for (const r of facts) checkedBySession.set(String(r.sid), (checkedBySession.get(String(r.sid)) ?? 0) + 1);
  const withoutSource = facts.filter((r) => r.verdict !== "unsupported" && sourcesCount(r.sources) === 0).length;
  const unsupported = facts.filter((r) => r.verdict === "unsupported").length;

  // Qualitätsereignisse im selben Ausschnitt
  // Die Demo-Folge läuft ohne Claude; Klicks darin sind keine Qualitätssignale.
  const ew: string[] = ["COALESCE(s.source, '') != 'demo'"];
  const ep: SQLInputValue[] = [];
  if (f.from) { ew.push("e.at >= ?"); ep.push(f.from); }
  if (f.to) { ew.push("e.at <= ?"); ep.push(endOf(f.to)); }
  if (f.sessionId) { ew.push("e.session_id = ?"); ep.push(f.sessionId); }
  if (f.mode) { ew.push("COALESCE(c.session_mode, s.mode) = ?"); ep.push(f.mode); }
  if (callOnly(f)) {
    // Ereignisse ohne zugehörigen Aufruf (z. B. Nutzerkorrekturen) lassen sich keinem Modell zuordnen.
    const cw = callWhere({ model: f.model, route: f.route, config: f.config, version: f.version, stage: f.stage });
    ew.push(`e.call_id IN (SELECT c.id FROM ai_calls c ${cw.sql})`);
    ep.push(...cw.params);
  }
  const events = d.prepare(`SELECT e.*, c.stage call_stage FROM quality_events e LEFT JOIN ai_calls c ON c.id = e.call_id LEFT JOIN sessions s ON s.id = e.session_id WHERE ${ew.join(" AND ")}`).all(...ep) as Row[];
  const counts: Record<string, number> = Object.fromEntries(Object.keys(QUALITY_LABELS).map((k) => [k, 0]));
  let verdictChanges = 0;
  let rechecksDone = 0;
  const eventsBySession = new Map<string, Record<string, number>>();
  for (const e of events) {
    const k = String(e.kind);
    counts[k] = (counts[k] ?? 0) + 1;
    const bs = eventsBySession.get(String(e.session_id)) ?? {};
    bs[k] = (bs[k] ?? 0) + 1;
    eventsBySession.set(String(e.session_id), bs);
    if (k === "verdict" && e.before) {
      rechecksDone++;
      try {
        if (JSON.parse(String(e.before)).verdict !== JSON.parse(String(e.after)).verdict) {
          verdictChanges++;
          bs.verdict_change = (bs.verdict_change ?? 0) + 1;
        }
      } catch {}
    }
  }
  const reviewCorrections = counts.review_added + counts.review_moved + counts.review_merged;

  const stages = [...new Set(rows.map((r) => String(r.stage)))];
  const byStage = stages.map((st) => stageMetrics(rows.filter((r) => r.stage === st), hours, st)).sort((a, b) => (b.listUsd ?? b.paidUsd) - (a.listUsd ?? a.paidUsd));
  const total = stageMetrics(rows, hours, "Gesamt");
  const claudeTotal = stageMetrics(claudeRows, hours, "Claude");
  const checks = byStage.find((s) => s.stage === "Faktencheck");

  const titles = new Map((d.prepare("SELECT id, title, mode FROM sessions").all() as Row[]).map((r) => [String(r.id), { title: String(r.title), mode: String(r.mode) }]));
  const bySession = sessionIds.map((sid) => {
    const list = rows.filter((r) => r.session_id === sid);
    const h = hoursBySession.get(sid) ?? 0;
    const m = stageMetrics(list, h, sid);
    const checked = checkedBySession.get(sid) ?? 0;
    const ev = eventsBySession.get(sid) ?? {};
    const corr = (ev.review_added ?? 0) + (ev.review_moved ?? 0) + (ev.review_merged ?? 0);
    const checkList = list.filter((r) => r.stage === "Faktencheck").reduce((n, r) => n + Number(r.list_usd ?? 0), 0);
    return {
      id: sid,
      title: titles.get(sid)?.title ?? String(list[0]?.session_title ?? sid),
      exists: titles.has(sid),
      mode: titles.get(sid)?.mode ?? String(list[0]?.session_mode ?? ""),
      hours: h,
      ...pick(m, ["calls", "errors", "paidUsd", "listUsd", "listKnownCalls", "tokens", "helperTokens", "cacheHitRate", "listPerHour", "paidPerHour"]),
      checkedFacts: checked,
      listPerCheckedFact: per(checkList, checked),
      reviewCorrections: corr,
      correctionsPerHour: per(corr, h),
      userClaims: ev.user_claim ?? 0,
      userNotes: ev.user_note ?? 0,
      verdictChanges: ev.verdict_change ?? 0,
    };
  }).sort((a, b) => (b.listUsd ?? b.paidUsd) - (a.listUsd ?? a.paidUsd));

  // Modelle: Hauptmodell und Hilfsmodelle getrennt
  const pw = callWhere(f);
  const byModel = (d.prepare(`SELECT p.model, p.role, p.via, p.service, COUNT(DISTINCT p.call_id) calls,
      SUM(p.tokens) tokens, SUM(p.input_tokens) input, SUM(p.output_tokens) output, SUM(p.cache_read_tokens) cacheRead, SUM(p.cache_write_tokens) cacheWrite,
      SUM(p.searches) searches, SUM(p.fetches) fetches, SUM(p.minutes) minutes, SUM(p.list_usd) listUsd, COUNT(p.list_usd) listKnown, COUNT(*) parts,
      SUM(p.paid_usd) paidUsd, SUM(p.cli_cost_usd) cliCostUsd
    FROM ai_call_parts p JOIN ai_calls c ON c.id = p.call_id ${pw.sql} GROUP BY p.model, p.role, p.via, p.service ORDER BY tokens DESC`).all(...pw.params) as Row[])
    .map((r) => ({ ...r, listUsd: Number(r.listKnown) === Number(r.parts) ? r.listUsd : null }));
  const helperByStage = d.prepare(`SELECT c.stage, p.model, SUM(p.tokens) tokens, COUNT(DISTINCT p.call_id) calls FROM ai_call_parts p JOIN ai_calls c ON c.id = p.call_id ${pw.sql} ${pw.sql ? "AND" : "WHERE"} p.role = 'helper' GROUP BY c.stage, p.model`).all(...pw.params);

  const byDay = new Map<string, { day: string; paidUsd: number; listUsd: number; calls: number }>();
  for (const r of rows) {
    const day = String(r.at).slice(0, 10);
    const x = byDay.get(day) ?? { day, paidUsd: 0, listUsd: 0, calls: 0 };
    x.paidUsd += Number(r.paid_usd ?? 0);
    x.listUsd += Number(r.list_usd ?? 0);
    x.calls++;
    byDay.set(day, x);
  }

  const checkedFacts = facts.length;
  return {
    filter: f,
    generatedAt: new Date().toISOString(),
    hours,
    totals: {
      ...total,
      claudeCalls: claudeRows.length,
      legacyCalls: rows.filter((r) => r.legacy).length,
      deepgramMinutes: rows.reduce((n, r) => n + Number(r.minutes ?? 0), 0),
      aboShareCalls: rate(claudeTotal.aboCalls, claudeRows.length),
      aboShareList: rate(claudeRows.filter((r) => r.route === "Abo").reduce((n, r) => n + Number(r.list_usd ?? 0), 0), claudeRows.reduce((n, r) => n + Number(r.list_usd ?? 0), 0)),
      claudeListUsd: claudeTotal.listUsd,
      claudePaidUsd: claudeTotal.paidUsd,
      claudeListPerHour: claudeTotal.listPerHour,
      checkedFacts,
      listPerCheckedFact: per(checks?.listUsd ?? null, checkedFacts),
      paidPerCheckedFact: per(checks?.paidUsd ?? null, checkedFacts),
      tokensPerCheckedFact: per(checks?.tokens ?? null, checkedFacts),
    },
    byStage,
    bySession,
    byModel,
    helperByStage,
    byDay: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
    quality: {
      counts,
      perHour: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, per(v, hours)])),
      reviewCorrections,
      reviewCorrectionsPerHour: per(reviewCorrections, hours),
      verdictChanges,
      rechecksDone,
      verdictChangeRate: rate(verdictChanges, rechecksDone),
      checkedFacts,
      factsWithoutSource: withoutSource,
      factsUnsupported: unsupported,
      withoutSourceRate: rate(withoutSource, checkedFacts),
      attributable: !callOnly(f),
    },
    logErrors: analyticsErrors(),
  };
}

function pick<T extends object, K extends keyof T>(o: T, keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((k) => [k, o[k]])) as Pick<T, K>;
}

/** Auswahllisten für die Filter der Analytics-Ansicht. */
export function analyticsOptions(d: DatabaseSync) {
  const col = (c: string) => (d.prepare(`SELECT ${c} v, COUNT(*) n FROM ai_calls WHERE ${c} != '' GROUP BY ${c} ORDER BY n DESC`).all() as Row[]).map((r) => ({ value: String(r.v), calls: Number(r.n) }));
  const range = d.prepare("SELECT MIN(at) first, MAX(at) last FROM ai_calls").get() as Row;
  return {
    sessions: (d.prepare(`SELECT c.session_id id, MAX(COALESCE(s.title, c.session_title)) title, MAX(c.session_mode) mode, s.id IS NOT NULL exists_, MAX(c.at) last
      FROM ai_calls c LEFT JOIN sessions s ON s.id = c.session_id GROUP BY c.session_id ORDER BY last DESC`).all() as Row[])
      .map((r) => ({ id: String(r.id), title: String(r.title), mode: String(r.mode), exists: !!r.exists_ })),
    modes: col("session_mode"),
    models: col("main_model"),
    routes: col("route"),
    configs: col("config_key"),
    versions: col("prompt_version"),
    stages: col("stage"),
    first: (range?.first as string) ?? null,
    last: (range?.last as string) ?? null,
  };
}

// ---------------------------------------------------------------- Export

export type ExportKind = "calls" | "parts" | "events" | "labels" | "testsets";

export function exportRows(d: DatabaseSync, kind: ExportKind, f: AnalyticsFilter = {}): Row[] {
  const { sql, params } = callWhere(f);
  if (kind === "calls") return d.prepare(`SELECT * FROM ai_calls c ${sql} ORDER BY c.at`).all(...params) as Row[];
  if (kind === "parts") return d.prepare(`SELECT p.*, c.session_id, c.at, c.stage, c.route FROM ai_call_parts p JOIN ai_calls c ON c.id = p.call_id ${sql} ORDER BY c.at, p.seq`).all(...params) as Row[];
  if (kind === "events") {
    const w: string[] = [];
    const p: SQLInputValue[] = [];
    if (f.from) { w.push("at >= ?"); p.push(f.from); }
    if (f.to) { w.push("at <= ?"); p.push(endOf(f.to)); }
    if (f.sessionId) { w.push("session_id = ?"); p.push(f.sessionId); }
    return d.prepare(`SELECT * FROM quality_events ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY id`).all(...p) as Row[];
  }
  if (kind === "labels") return d.prepare("SELECT * FROM gold_labels ORDER BY id").all() as Row[];
  return d.prepare("SELECT i.set_id, i.item_id, i.session_id, session_title, session_mode, start, end, transcript_hash, segments, claims, f.context FROM test_set_items i LEFT JOIN frozen_context f USING(set_id,session_id) ORDER BY i.set_id, item_id").all() as Row[];
}

export function toCsv(rows: Row[]): string {
  if (!rows.length) return "";
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return "";
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n") + "\n";
}

// ---------------------------------------------------------------- Testmenge und Musterlösungen

export interface FreezeOptions {
  name: string;
  /** Feste Auswahl; sonst bestimmt `seed` die Folgen reproduzierbar. */
  sessionIds?: string[];
  maxSessions?: number;
  windowMinutes?: number;
  windowsPerSession?: number;
  seed?: string;
  note?: string;
}

const hashNum = (s: string) => parseInt(createHash("sha256").update(s).digest("hex").slice(0, 8), 16) / 0xffffffff;

/**
 * Friert eine Testmenge ein: wählt reproduzierbar Gesprächsausschnitte aus gespeicherten Folgen und
 * kopiert Transkript (samt Sprechern) und die damals erkannten Fakten. Spätere Änderungen oder das
 * Löschen der Folge verändern die Testmenge nicht.
 */
export function freezeTestSet(d: DatabaseSync, o: FreezeOptions) {
  const name = o.name.trim();
  if (!name) throw new Error("Name fehlt.");
  if (d.prepare("SELECT 1 FROM test_sets WHERE name = ?").get(name)) throw new Error("Eine Testmenge mit diesem Namen gibt es schon.");
  const seed = o.seed ?? name;
  const windowSec = Math.max(1, o.windowMinutes ?? 10) * 60;
  const perSession = Math.max(1, Math.min(10, o.windowsPerSession ?? 1));
  const candidates = (d.prepare(`SELECT s.* FROM sessions s WHERE s.source != 'demo'
    AND (EXISTS (SELECT 1 FROM segments x WHERE x.session_id = s.id) OR EXISTS (SELECT 1 FROM episode_transcripts t WHERE t.session_id = s.id))`).all() as Row[]);
  const chosen = o.sessionIds?.length
    ? candidates.filter((s) => o.sessionIds!.includes(String(s.id)))
    : [...candidates].sort((a, b) => hashNum(`${seed}|${a.id}`) - hashNum(`${seed}|${b.id}`)).slice(0, Math.max(1, o.maxSessions ?? 5));
  if (!chosen.length) throw new Error("Keine gespeicherte Folge mit Transkript gefunden.");
  const id = `ts_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const items: { itemId: string; sessionId: string; start: number; end: number; segments: number; claims: number }[] = [];
  d.exec("BEGIN IMMEDIATE");
  try {
    d.prepare("INSERT INTO test_sets (id, name, created_at, criteria, note) VALUES (?,?,?,?,?)").run(id, name, new Date().toISOString(),
      JSON.stringify({ seed, windowMinutes: windowSec / 60, windowsPerSession: perSession, maxSessions: o.maxSessions ?? 5, sessionIds: chosen.map((s) => s.id) }), o.note ?? "");
    const ins = d.prepare(`INSERT INTO test_set_items (set_id,item_id,session_id,session_title,session_mode,source_url,audio_url,start,end,segments,claims,transcript_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const s of chosen) {
      const sid = String(s.id);
      const outline = (table: "topics" | "aspects") => d.prepare("SELECT * FROM " + table + " WHERE session_id=? ORDER BY id").all(sid);
      d.prepare("INSERT INTO frozen_context VALUES (?,?,?)").run(id, sid, JSON.stringify({
        dossier: s.context_dossier, profile: s.profile, routing: s.ai_profile, focus: s.focus,
        topics: outline("topics"), aspects: outline("aspects"),
      }));
      const names = new Map((d.prepare("SELECT id, label, name, alias_of FROM speakers WHERE session_id = ?").all(sid) as Row[]).map((r) => [String(r.id), r]));
      const speakerName = (id: unknown) => {
        let sp = names.get(String(id));
        for (let i = 0; sp?.alias_of && i < 5; i++) sp = names.get(String(sp.alias_of)) ?? sp;
        return sp ? String(sp.name ?? sp.label) : String(id);
      };
      let segs = (d.prepare("SELECT id, speaker_id, start, end, text, kind, quoted FROM segments WHERE session_id = ? ORDER BY start").all(sid) as Row[])
        .map((r) => ({ id: String(r.id), speaker: speakerName(r.speaker_id), start: Number(r.start), end: Number(r.end), text: String(r.text), kind: String(r.kind ?? "conversation"), quoted: r.quoted ?? null }));
      if (!segs.length) {
        const raw = d.prepare("SELECT segments FROM episode_transcripts WHERE session_id = ?").get(sid) as Row | undefined;
        const list = raw ? (JSON.parse(String(raw.segments)) as { speaker: number; start: number; end: number; text: string }[]) : [];
        segs = list.map((r, i) => ({ id: `raw${i}`, speaker: `Sprecher ${r.speaker}`, start: r.start, end: r.end, text: r.text, kind: "conversation", quoted: null }));
      }
      if (!segs.length) continue;
      const first = segs[0].start;
      const last = segs[segs.length - 1].end;
      const span = last - first;
      const windows = span <= windowSec ? [[first, last]] : Array.from({ length: perSession }, (_, k) => {
        const slot = (span - windowSec) / perSession;
        const a = first + slot * k + hashNum(`${seed}|${sid}|${k}`) * slot;
        return [a, a + windowSec];
      });
      windows.forEach(([a, b], k) => {
        const part = segs.filter((x) => x.start >= a && x.start < b);
        if (!part.length) return;
        const claims = (d.prepare("SELECT * FROM claims WHERE session_id = ? AND start >= ? AND start < ? ORDER BY start").all(sid, a, b) as Row[]).map((c) => ({
          id: c.id, text: c.text, quote: c.quote, start: c.start, segmentId: c.segment_id, speaker: speakerName(c.speaker_id), type: c.type,
          checkworthiness: c.checkworthiness, aside: !!c.aside, byUser: !!c.by_user, verdict: c.verdict, confidence: c.confidence, finding: c.finding,
          sources: sourcesCount(c.sources), sourceTexts: c.sources, researchGroup: c.research_group || null,
        }));
        const segJson = JSON.stringify(part);
        const itemId = `${sid}#${k + 1}`;
        ins.run(id, itemId, sid, String(s.title), String(s.mode), (s.source_url as string) ?? null, (s.audio_url as string) ?? null, part[0].start, part[part.length - 1].end, segJson, JSON.stringify(claims), createHash("sha256").update(segJson).digest("hex").slice(0, 16));
        items.push({ itemId, sessionId: sid, start: part[0].start, end: part[part.length - 1].end, segments: part.length, claims: claims.length });
      });
    }
    if (!items.length) throw new Error("Keine Ausschnitte gefunden.");
    d.exec("COMMIT");
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
  return { id, name, items };
}

export function listTestSets(d: DatabaseSync) {
  return (d.prepare(`SELECT t.*, (SELECT COUNT(*) FROM test_set_items i WHERE i.set_id = t.id) items,
      (SELECT COUNT(*) FROM gold_labels l WHERE l.set_id = t.id) labels FROM test_sets t ORDER BY created_at DESC`).all() as Row[])
    .map((r) => ({ ...r, criteria: JSON.parse(String(r.criteria)) }));
}

/** Arten von Musterlösungen. */
export const LABEL_KINDS = {
  verdict: "Richtiges Urteil (true, partly, misleading, false, unsupported)",
  missed: "Übersehener Fakt (Text in value, Stelle in start/quote)",
  aside: "Beiwerk ja/nein (value: yes | no)",
  not_a_claim: "Kein prüfbarer Fakt",
  duplicate: "Dublette (value: ID des Originals)",
  checkworthiness: "Prüfwürdigkeit 0–1 (value)",
  speaker: "Richtiger Sprecher (value)",
  topic: "Richtiges Gesprächsthema (value)",
} as const;

export interface GoldLabel {
  setId: string;
  itemId: string;
  claimId?: string | null;
  kind: keyof typeof LABEL_KINDS;
  value?: string;
  start?: number | null;
  quote?: string | null;
  note?: string;
  author?: string;
}

/** Musterlösungen sind ebenfalls append-only: eine Korrektur ist ein neues Label, das jüngste gilt. */
export function addGoldLabel(d: DatabaseSync, l: GoldLabel) {
  if (!(l.kind in LABEL_KINDS)) throw new Error(`Unbekannte Label-Art: ${l.kind}`);
  if (!d.prepare("SELECT 1 FROM test_set_items WHERE set_id = ? AND item_id = ?").get(l.setId, l.itemId)) throw new Error("Ausschnitt nicht in der Testmenge.");
  if (l.kind === "verdict" && !FINAL_VERDICTS.includes(l.value ?? "")) throw new Error("Ungültiges Urteil.");
  const r = d.prepare("INSERT INTO gold_labels (set_id,item_id,claim_id,kind,value,start,quote,note,author,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(l.setId, l.itemId, l.claimId ?? null, l.kind, l.value ?? "", l.start ?? null, l.quote ?? null, l.note ?? "", l.author ?? "nutzer", new Date().toISOString());
  return Number(r.lastInsertRowid);
}

export function goldLabels(d: DatabaseSync, setId: string) {
  return d.prepare("SELECT * FROM gold_labels WHERE set_id = ? ORDER BY id").all(setId) as Row[];
}
