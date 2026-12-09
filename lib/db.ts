
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import type { Claim, Op, Session, SessionListItem, Snapshot, Verdict } from "./types";
import { legacyReportTitle, applyOp, resolveSpeaker, voiceOf } from "./tree";
import { publish } from "./bus";
import { seedDemo } from "./seed";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL, source_url TEXT, audio_url TEXT,
  summary TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'idle', created_at TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'complete', progress TEXT NOT NULL DEFAULT '', cost_usd REAL NOT NULL DEFAULT 0, analyzed_until REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS speakers (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, label TEXT NOT NULL, name TEXT, color INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS segments (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, speaker_id TEXT NOT NULL,
  start REAL NOT NULL, end REAL NOT NULL, text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS topics (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS aspects (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, topic_id TEXT NOT NULL, title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, aspect_id TEXT NOT NULL, text TEXT NOT NULL, quote TEXT NOT NULL,
  speaker_id TEXT NOT NULL, start REAL NOT NULL, segment_id TEXT, type TEXT NOT NULL, checkworthiness REAL NOT NULL,
  verdict TEXT NOT NULL, confidence REAL, reasoning TEXT NOT NULL DEFAULT '', sources TEXT NOT NULL DEFAULT '[]',
  checked_at TEXT, position INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, session_title TEXT NOT NULL, at TEXT NOT NULL,
  purpose TEXT NOT NULL, service TEXT NOT NULL, model TEXT NOT NULL, quantity REAL NOT NULL, unit TEXT NOT NULL, usd REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_seg_session ON segments(session_id);
CREATE INDEX IF NOT EXISTS idx_claim_session ON claims(session_id);
`;

const g = globalThis as unknown as { __db?: DatabaseSync };

export function db(): DatabaseSync {
  if (!g.__db) {
    const dir = path.join(process.cwd(), "data");
    fs.mkdirSync(dir, { recursive: true });
    const d = new DatabaseSync(path.join(dir, "app.db"));
    d.exec("PRAGMA journal_mode = WAL;");
    g.__db = d;
    migrate(d);
    const n = d.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number };
    if (n.n === 0) {
      seedDemo();
    }
  }
  if (!migrated) migrate(g.__db);
  return g.__db;
}

// Schema bei jedem (Neu-)Laden des Moduls angleichen – auch bei laufendem Server.
let migrated = false;
function migrate(d: DatabaseSync) {
  migrated = true;
  d.exec(SCHEMA);
  try {
    d.exec("ALTER TABLE claims ADD COLUMN finding TEXT NOT NULL DEFAULT ''");
  } catch {}
  try {
    d.exec("ALTER TABLE speakers ADD COLUMN alias_of TEXT");
  } catch {}
  try {
    d.exec("ALTER TABLE speakers ADD COLUMN guess TEXT");
  } catch {}
  try { d.exec("ALTER TABLE segments ADD COLUMN kind TEXT NOT NULL DEFAULT 'conversation'"); } catch {}
  for (const table of ["segments", "claims"]) {
    try { d.exec(`ALTER TABLE ${table} ADD COLUMN source_speaker_id TEXT`); } catch {}
    d.exec(`UPDATE ${table} SET source_speaker_id = speaker_id WHERE source_speaker_id IS NULL`);
    try { d.exec(`ALTER TABLE ${table} ADD COLUMN manual_speaker_id TEXT`); } catch {}
  }
  try { d.exec("ALTER TABLE segments ADD COLUMN quoted TEXT"); } catch {}
  for (const col of ["context_notes", "context_dossier", "context_status"]) {
    try {
      d.exec(`ALTER TABLE sessions ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
    } catch {}
  }
  try { d.exec("ALTER TABLE sessions ADD COLUMN current_topic_id TEXT"); } catch {}
  try { d.exec("ALTER TABLE sessions ADD COLUMN follow_topic_check INTEGER NOT NULL DEFAULT 0"); } catch {}
  try { d.exec("ALTER TABLE topics ADD COLUMN thesis TEXT"); } catch {}
  try { d.exec("ALTER TABLE topics ADD COLUMN review TEXT"); } catch {}
  try { d.exec("ALTER TABLE claims ADD COLUMN research_group TEXT"); } catch {}
  try { d.exec("ALTER TABLE claims ADD COLUMN by_user INTEGER NOT NULL DEFAULT 0"); } catch {}
  try { d.exec("ALTER TABLE claims ADD COLUMN user_note TEXT NOT NULL DEFAULT ''"); } catch {}
  try {
    d.exec("ALTER TABLE sessions ADD COLUMN throttle TEXT NOT NULL DEFAULT ''");
  } catch {}
}

type Row = Record<string, unknown>;

function toSession(r: Row): Session {
  return {
    followTopicCheck: !!r.follow_topic_check,
    currentTopicId: (r.current_topic_id as string) || undefined,
    id: r.id as string,
    title: r.title as string,
    source: r.source as Session["source"],
    sourceUrl: (r.source_url as string) ?? null,
    audioUrl: (r.audio_url as string) ?? null,
    summary: r.summary as string,
    status: r.status as Session["status"],
    createdAt: r.created_at as string,
    mode: (r.mode as Session["mode"]) ?? "complete",
    progress: (r.progress as string) ?? "",
    costUsd: (r.cost_usd as number) ?? 0,
    analyzedUntil: (r.analyzed_until as number) ?? 0,
    contextNotes: (r.context_notes as string) ?? "",
    contextDossier: (r.context_dossier as string) ?? "",
    contextStatus: ((r.context_status as string) ?? "") as Session["contextStatus"],
    throttle: ((r.throttle as string) ?? "") as Session["throttle"],
  };
}

function toClaim(r: Row): Claim {
  return {
    id: r.id as string,
    aspectId: r.aspect_id as string,
    researchGroup: ((r.research_group as string | null) ?? legacyReportTitle(r.text as string, r.type as Claim["type"])) || undefined,
    text: r.text as string,
    quote: r.quote as string,
    speakerId: r.speaker_id as string,
    sourceSpeakerId: (r.source_speaker_id as string) ?? (r.speaker_id as string),
    manualSpeakerId: (r.manual_speaker_id as string) || undefined,
    start: r.start as number,
    segmentId: (r.segment_id as string) ?? null,
    type: r.type as Claim["type"],
    checkworthiness: r.checkworthiness as number,
    verdict: r.verdict as Verdict,
    confidence: (r.confidence as number) ?? null,
    reasoning: r.reasoning as string,
    finding: (r.finding as string) ?? "",
    userNote: (r.user_note as string) || undefined,
    byUser: r.by_user ? true : undefined,
    sources: JSON.parse(r.sources as string),
    checkedAt: (r.checked_at as string) ?? null,
    position: r.position as number,
  };
}

export function getSnapshot(id: string): Snapshot | null {
  const d = db();
  const s = d.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row | undefined;
  if (!s) return null;
  return {
    session: toSession(s),
    mergedSpeakers: (d.prepare("SELECT * FROM speakers WHERE session_id = ? AND alias_of IS NOT NULL ORDER BY label").all(id) as Row[]).map((r) => ({
      id: r.id as string, label: r.label as string, name: (r.name as string) ?? null, color: r.color as number, guess: (r.guess as string) ?? null,
    })),
    speakerAliases: Object.fromEntries(
      (d.prepare("SELECT id, alias_of FROM speakers WHERE session_id = ? AND alias_of IS NOT NULL").all(id) as Row[]).map((r) => [r.id as string, r.alias_of as string]),
    ),
    speakers: (d.prepare("SELECT * FROM speakers WHERE session_id = ? AND alias_of IS NULL ORDER BY label").all(id) as Row[]).map((r) => ({
      id: r.id as string,
      label: r.label as string,
      name: (r.name as string) ?? null,
      color: r.color as number,
      guess: (r.guess as string | null) ?? null,
    })),
    segments: (d.prepare("SELECT * FROM segments WHERE session_id = ? ORDER BY start").all(id) as Row[]).map((r) => ({
      id: r.id as string,
      speakerId: r.speaker_id as string,
      sourceSpeakerId: (r.source_speaker_id as string) ?? (r.speaker_id as string),
      manualSpeakerId: (r.manual_speaker_id as string) || undefined,
      start: r.start as number,
      end: r.end as number,
      text: r.text as string,
      kind: (r.kind as Snapshot["segments"][number]["kind"]) ?? "conversation",
      quoted: (r.quoted as string) || undefined,
    })),
    topics: (d.prepare("SELECT * FROM topics WHERE session_id = ? ORDER BY position").all(id) as Row[]).map((r) => ({
      thesis: (r.thesis as string) || undefined,
      review: r.review ? JSON.parse(r.review as string) : undefined,
      id: r.id as string,
      title: r.title as string,
      summary: r.summary as string,
      position: r.position as number,
    })),
    aspects: (d.prepare("SELECT * FROM aspects WHERE session_id = ? ORDER BY position").all(id) as Row[]).map((r) => ({
      id: r.id as string,
      topicId: r.topic_id as string,
      title: r.title as string,
      summary: r.summary as string,
      position: r.position as number,
    })),
    claims: (d.prepare("SELECT * FROM claims WHERE session_id = ? ORDER BY start").all(id) as Row[]).map(toClaim),
  };
}

export function listSessions(): SessionListItem[] {
  const d = db();
  const rows = d.prepare("SELECT * FROM sessions ORDER BY created_at DESC").all() as Row[];
  return rows.map((r) => {
    const id = r.id as string;
    const topics = d.prepare("SELECT COUNT(*) AS n FROM topics WHERE session_id = ?").get(id) as { n: number };
    const verdicts = (d.prepare("SELECT verdict FROM claims WHERE session_id = ?").all(id) as Row[]).map((x) => x.verdict as Verdict);
    return { session: toSession(r), topicCount: topics.n, claimCount: verdicts.length, verdicts };
  });
}

export function createSession(s: Session) {
  db()
    .prepare("INSERT INTO sessions (id,title,source,source_url,audio_url,summary,status,created_at,mode,progress,cost_usd,analyzed_until,context_notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(s.id, s.title, s.source, s.sourceUrl, s.audioUrl, s.summary, s.status, s.createdAt, s.mode, s.progress, s.costUsd, s.analyzedUntil, s.contextNotes);
}

export function addSpeaker(sessionId: string, sp: { id: string; label: string; name: string | null; color: number }) {
  db().prepare("INSERT INTO speakers (id,session_id,label,name,color) VALUES (?,?,?,?,?)").run(sp.id, sessionId, sp.label, sp.name, sp.color);
}

export function deleteSession(id: string) {
  const d = db();
  for (const t of ["speakers", "segments", "topics", "aspects", "claims"]) d.prepare(`DELETE FROM ${t} WHERE session_id = ?`).run(id);
  d.prepare("DELETE FROM sessions WHERE id = ?").run(id);
}

/** Schreibt eine Operation in die DB (ohne Event). */
export function persistOp(sessionId: string, op: Op) {
  const d = db();
  if (op.type === "interim") return; // flüchtig, nur für die Anzeige
  switch (op.type) {
    case "add_segment": {
      const x = op.segment;
      d.prepare("INSERT INTO segments (id,session_id,speaker_id,start,end,text,source_speaker_id,kind,manual_speaker_id) VALUES (?,?,?,?,?,?,?,?,?)").run(x.id, sessionId, resolveSpeaker(getSnapshot(sessionId)!, voiceOf(x)), x.start, x.end, x.text, x.sourceSpeakerId ?? x.speakerId, x.kind ?? "conversation", x.manualSpeakerId ?? null);
      break;
    }
    case "segment_kind":
      d.prepare("UPDATE segments SET kind = ?, quoted = ? WHERE session_id = ? AND id = ?").run(op.kind, op.kind === "clip" ? op.quoted || getSnapshot(sessionId)?.segments.find((x) => x.id === op.id)?.quoted || null : null, sessionId, op.id);
      break;
    case "add_topic": {
      const x = op.topic;
      d.prepare("INSERT INTO topics (id,session_id,title,summary,position) VALUES (?,?,?,?,?)").run(x.id, sessionId, x.title, x.summary, x.position);
      break;
    }
    case "add_aspect": {
      const x = op.aspect;
      d.prepare("INSERT INTO aspects (id,session_id,topic_id,title,summary,position) VALUES (?,?,?,?,?,?)").run(x.id, sessionId, x.topicId, x.title, x.summary, x.position);
      break;
    }
    case "add_claim": {
      const c = op.claim;
      d.prepare(
        `INSERT INTO claims (id,session_id,aspect_id,text,quote,speaker_id,start,segment_id,type,checkworthiness,verdict,confidence,reasoning,sources,checked_at,position,finding,source_speaker_id,by_user,manual_speaker_id,research_group)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(c.id, sessionId, c.aspectId, c.text, c.quote, resolveSpeaker(getSnapshot(sessionId)!, voiceOf(c)), c.start, c.segmentId, c.type, c.checkworthiness, c.verdict, c.confidence, c.reasoning, JSON.stringify(c.sources), c.checkedAt, c.position, c.finding, c.sourceSpeakerId ?? c.speakerId, c.byUser ? 1 : 0, c.manualSpeakerId ?? null, c.researchGroup ?? "");
      break;
    }
    case "rename":
      d.prepare(`UPDATE ${op.kind === "topic" ? "topics" : "aspects"} SET title = ? WHERE id = ?`).run(op.title, op.id);
      break;
    case "topic_thesis":
      d.prepare("UPDATE topics SET thesis=? WHERE session_id=? AND id=?").run(op.thesis, sessionId, op.topicId);
      break;
    case "topic_review":
      d.prepare("UPDATE topics SET review=? WHERE session_id=? AND id=?").run(JSON.stringify(op.review),sessionId,op.topicId);
      break;
    case "update_summary":
      d.prepare(`UPDATE ${op.kind === "session" ? "sessions" : op.kind === "topic" ? "topics" : "aspects"} SET summary = ? WHERE id = ?`).run(op.summary, op.id);
      break;
    case "merge_topics":
      d.prepare("UPDATE aspects SET topic_id = ? WHERE topic_id = ?").run(op.into, op.from);
      d.prepare("DELETE FROM topics WHERE id = ?").run(op.from);
      break;
    case "move_aspect":
      d.prepare("UPDATE aspects SET topic_id = ? WHERE id = ?").run(op.topicId, op.aspectId);
      break;
    case "update_claim":
      d.prepare("UPDATE claims SET text = ?, quote = ?, checkworthiness = ? WHERE session_id = ? AND id = ?").run(op.text, op.quote, op.checkworthiness, sessionId, op.claimId);
      break;
    case "claim_note":
      d.prepare("UPDATE claims SET user_note = ? WHERE session_id = ? AND id = ?").run(op.note, sessionId, op.claimId);
      break;
    case "set_check":
      d.prepare("UPDATE claims SET verdict = ?, confidence = ?, reasoning = ?, finding = ?, sources = ?, checked_at = ? WHERE id = ?").run(
        op.verdict, op.confidence, op.reasoning, op.finding, JSON.stringify(op.sources), op.checkedAt, op.claimId,
      );
      break;
    case "rename_speaker":
      d.prepare("UPDATE speakers SET name = ? WHERE id = ?").run(op.name, op.id);
      break;
    case "set_segment_speaker":
    case "merge_speakers":
    case "unmerge_speaker": {
      const current = getSnapshot(sessionId);
      if (!current) break;
      const next = applyOp(current, op);
      d.exec("BEGIN IMMEDIATE");
      try {
        const link = d.prepare("UPDATE speakers SET alias_of = ?, guess = ? WHERE session_id = ? AND id = ?");
        for (const sp of [...next.speakers, ...(next.mergedSpeakers ?? [])]) link.run(next.speakerAliases?.[sp.id] ?? null, sp.guess ?? null, sessionId, sp.id);
        for (const table of ["segments", "claims"] as const) {
          const update = d.prepare(`UPDATE ${table} SET speaker_id = ?, source_speaker_id = ?, manual_speaker_id = ? WHERE session_id = ? AND id = ?`);
          for (const x of next[table]) update.run(x.speakerId, x.sourceSpeakerId ?? x.speakerId, x.manualSpeakerId ?? null, sessionId, x.id);
        }
        d.exec("COMMIT");
      } catch (e) { d.exec("ROLLBACK"); throw e; }
      break;
    }
    case "speaker_guess":
      d.prepare("UPDATE speakers SET guess = ? WHERE id = ?").run(op.guess, op.id);
      break;
    case "add_speaker":
      d.prepare("INSERT OR IGNORE INTO speakers (id,session_id,label,name,color) VALUES (?,?,?,?,?)").run(op.speaker.id, sessionId, op.speaker.label, op.speaker.name, op.speaker.color);
      break;
    case "session_meta": {
      const cols: Record<string, string> = { status: "status", progress: "progress", costUsd: "cost_usd", analyzedUntil: "analyzed_until", title: "title", summary: "summary", contextNotes: "context_notes", contextDossier: "context_dossier", contextStatus: "context_status", throttle: "throttle", followTopicCheck: "follow_topic_check", currentTopicId: "current_topic_id" };
      for (const [k, v] of Object.entries(op.patch)) if (cols[k] && v !== undefined) d.prepare(`UPDATE sessions SET ${cols[k]} = ? WHERE id = ?`).run(typeof v === "boolean" ? Number(v) : v as string | number, sessionId);
      break;
    }
  }
}

/** Persistiert und verteilt eine Operation an alle offenen Ansichten. */
export function applyAndPublish(sessionId: string, op: Op) {
  persistOp(sessionId, op);
  publish(sessionId, op);
}

// ---------------------------------------------------------------- Verbrauch

export interface UsageRow {
  purpose: "Gliederung" | "Sprecherzuordnung" | "Faktencheck" | "Transkription" | "Recherche";
  service: "Claude" | "Websuche" | "Deepgram";
  model: string;
  quantity: number;
  unit: "Tokens" | "Suchen" | "Minuten";
  usd: number;
}

export function recordUsage(sessionId: string, rows: UsageRow[]) {
  const d = db();
  const s = d.prepare("SELECT title FROM sessions WHERE id = ?").get(sessionId) as { title: string } | undefined;
  const ins = d.prepare(
    "INSERT INTO usage (session_id, session_title, at, purpose, service, model, quantity, unit, usd) VALUES (?,?,?,?,?,?,?,?,?)",
  );
  const at = new Date().toISOString();
  for (const r of rows) if (r.usd > 0 || r.quantity > 0) ins.run(sessionId, s?.title ?? "?", at, r.purpose, r.service, r.model, r.quantity, r.unit, r.usd);
}

/** Bisherige Claude-Kosten einer Folge (Tokens + Websuchen, ohne Deepgram). */
export function claudeCostOf(sessionId: string): number {
  const r = db().prepare("SELECT COALESCE(SUM(usd),0) usd FROM usage WHERE session_id = ? AND service IN ('Claude','Websuche')").get(sessionId) as { usd: number };
  return r.usd;
}

export interface UsageReport {
  totalUsd: number;
  byService: { service: string; model: string; unit: string; quantity: number; usd: number }[];
  byPurpose: { purpose: string; usd: number; calls: number }[];
  byDay: { day: string; usd: number }[];
  bySession: { id: string; title: string; usd: number; untracked: number; exists: boolean; parts: { purpose: string; usd: number }[] }[];
}

export interface SessionUsage {
  id: string;
  usd: number;
  claudeUsd: number;
  untracked: number;
  byPurpose: { purpose: string; usd: number; calls: number }[];
  byService: { service: string; model: string; unit: string; quantity: number; usd: number }[];
}

/** Verbrauch einer einzelnen Folge, aufgeschlüsselt nach Zweck und Dienst. */
export function sessionUsage(sessionId: string): SessionUsage | null {
  const d = db();
  const s = d.prepare("SELECT cost_usd FROM sessions WHERE id = ?").get(sessionId) as { cost_usd: number } | undefined;
  const byPurpose = d.prepare("SELECT purpose, SUM(usd) usd, COUNT(*) calls FROM usage WHERE session_id = ? GROUP BY purpose ORDER BY usd DESC").all(sessionId) as SessionUsage["byPurpose"];
  const byService = d
    .prepare("SELECT service, model, unit, SUM(quantity) quantity, SUM(usd) usd FROM usage WHERE session_id = ? GROUP BY service, model, unit ORDER BY usd DESC, quantity DESC")
    .all(sessionId) as SessionUsage["byService"];
  if (!s && !byPurpose.length) return null;
  const tracked = byPurpose.reduce((n, p) => n + p.usd, 0);
  const untracked = Math.max(0, (s?.cost_usd ?? 0) - tracked);
  return { id: sessionId, usd: tracked + untracked, claudeUsd: claudeCostOf(sessionId), untracked, byPurpose, byService };
}

export function usageReport(): UsageReport {
  const d = db();
  const byService = d
    .prepare("SELECT service, model, unit, SUM(quantity) quantity, SUM(usd) usd FROM usage GROUP BY service, model, unit ORDER BY usd DESC")
    .all() as UsageReport["byService"];
  const byPurpose = d.prepare("SELECT purpose, SUM(usd) usd, COUNT(*) calls FROM usage GROUP BY purpose ORDER BY usd DESC").all() as UsageReport["byPurpose"];
  const byDay = d.prepare("SELECT substr(at,1,10) day, SUM(usd) usd FROM usage GROUP BY day ORDER BY day DESC LIMIT 30").all() as UsageReport["byDay"];
  // Sitzungen: erfasster Verbrauch plus Altbestand (vor der Aufschlüsselung nur als Summe gespeichert)
  const tracked = new Map(
    (d.prepare("SELECT session_id id, MAX(session_title) title, SUM(usd) usd FROM usage GROUP BY session_id").all() as { id: string; title: string; usd: number }[]).map((r) => [r.id, r]),
  );
  const parts = new Map<string, { purpose: string; usd: number }[]>();
  for (const r of d.prepare("SELECT session_id id, purpose, SUM(usd) usd FROM usage GROUP BY session_id, purpose ORDER BY usd DESC").all() as { id: string; purpose: string; usd: number }[]) {
    if (!parts.has(r.id)) parts.set(r.id, []);
    parts.get(r.id)!.push({ purpose: r.purpose, usd: r.usd });
  }
  const sessions = d.prepare("SELECT id, title, cost_usd FROM sessions WHERE source != 'demo'").all() as { id: string; title: string; cost_usd: number }[];
  const bySession: UsageReport["bySession"] = sessions.map((s) => {
    const t = tracked.get(s.id)?.usd ?? 0;
    tracked.delete(s.id);
    return { id: s.id, title: s.title, usd: Math.max(t, s.cost_usd), untracked: Math.max(0, s.cost_usd - t), exists: true, parts: parts.get(s.id) ?? [] };
  });
  for (const t of tracked.values()) bySession.push({ id: t.id, title: t.title, usd: t.usd, untracked: 0, exists: false, parts: parts.get(t.id) ?? [] });
  bySession.sort((a, b) => b.usd - a.usd);
  const untracked = bySession.reduce((n, s) => n + s.untracked, 0);
  if (untracked > 0.0001) byService.push({ service: "Ohne Aufschlüsselung", model: "vor Einführung der Verbrauchsansicht", unit: "", quantity: 0, usd: untracked });
  const totalUsd = bySession.reduce((n, s) => n + s.usd, 0);
  return { totalUsd, byService, byPurpose, byDay, bySession };
}
