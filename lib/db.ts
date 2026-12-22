import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { removeEpisodeFile } from "./episodefile";
import type { RawSegment } from "./deepgram";
import type { Claim, ConversationContext, TopicAssessment, Op, Session, SessionListItem, Snapshot, Verdict } from "./types";
import { legacyReportTitle, applyOp, resolveSpeaker, voiceOf } from "./tree";
import { publish, publishResync } from "./bus";
import { DEMO_ID, seedDemo } from "./seed";
import { migrateAnalytics, opEvents, recordCall, safely, structureEvents, withCause, type CallRefs } from "./analytics";
import { getSettings } from "./settings";
import { upgradeModels } from "./models";
import type { Spend } from "./claude";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS comparisons (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sid TEXT NOT NULL, model TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL,
  expected INTEGER, answer INTEGER, ms INTEGER, usd REAL, at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS comparison_sid ON comparisons(sid);
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, at TEXT NOT NULL, call_id TEXT, task TEXT NOT NULL,
  claim_id TEXT, other_id TEXT, version TEXT NOT NULL, probability REAL, threshold REAL, mode TEXT NOT NULL,
  would INTEGER NOT NULL DEFAULT 0, usd REAL NOT NULL DEFAULT 0, detail TEXT
);
CREATE INDEX IF NOT EXISTS decision_session ON decisions(session_id, task);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL, source_url TEXT, audio_url TEXT,
  summary TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'idle', created_at TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'complete', progress TEXT NOT NULL DEFAULT '', cost_usd REAL NOT NULL DEFAULT 0, analyzed_until REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS episode_transcripts (
  session_id TEXT PRIMARY KEY, segments TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS speakers (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, label TEXT NOT NULL, name TEXT, color INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS segments (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, speaker_id TEXT NOT NULL,
  start REAL NOT NULL, end REAL NOT NULL, text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS live_runs (
  session_id TEXT NOT NULL, id TEXT NOT NULL, state TEXT NOT NULL,
  PRIMARY KEY (session_id, id)
);
CREATE TABLE IF NOT EXISTS topics (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_contexts (
  session_id TEXT NOT NULL, owner_id TEXT NOT NULL, research_group TEXT NOT NULL, at REAL NOT NULL,
  text TEXT NOT NULL, central_claim_id TEXT, current INTEGER NOT NULL,
  PRIMARY KEY (session_id, owner_id, research_group, at)
);
CREATE TABLE IF NOT EXISTS topic_assessments (
  session_id TEXT NOT NULL, owner_id TEXT NOT NULL, research_group TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (session_id, owner_id, research_group)
);
CREATE TABLE IF NOT EXISTS historical_reviews (
  session_id TEXT NOT NULL, topic_id TEXT NOT NULL, original_topic_id TEXT NOT NULL, review TEXT NOT NULL,
  PRIMARY KEY (session_id, original_topic_id)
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
CREATE TABLE IF NOT EXISTS subscription_windows (
  kind TEXT PRIMARY KEY, utilization REAL, resets_at INTEGER NOT NULL, status TEXT, observed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS subscription_pause (scope TEXT PRIMARY KEY, until INTEGER NOT NULL);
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
    } else {
      // Ältere Installationen hatten eine synthetische Demo ohne Ton. Die echte Demo startet im Mitlauf-Modus.
      const demo = d.prepare("SELECT audio_url, mode FROM sessions WHERE id = ?").get(DEMO_ID) as { audio_url?: string; mode?: string } | undefined;
      if (demo && (!demo.audio_url || demo.mode !== "follow")) seedDemo();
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
  if (!d.prepare("PRAGMA table_info(sessions)").all().some(c => c.name === "ai_profile")) d.exec("ALTER TABLE sessions ADD COLUMN ai_profile TEXT");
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
  for (const col of ["context_notes", "context_dossier", "context_status", "tab_context"]) {
    try {
      d.exec(`ALTER TABLE sessions ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
    } catch {}
  }
  try { d.exec("ALTER TABLE sessions ADD COLUMN current_topic_id TEXT"); } catch {}
  try { d.exec("ALTER TABLE sessions ADD COLUMN reviewed_until REAL NOT NULL DEFAULT 0"); } catch {}
  for (const col of ["profile", "focus", "overview"]) {
    try { d.exec(`ALTER TABLE sessions ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`); } catch {}
  }
  if (d.prepare("PRAGMA table_info(topics)").all().some(col => col.name === "review")) {
    d.exec(`INSERT OR IGNORE INTO historical_reviews (session_id,topic_id,original_topic_id,review)
      SELECT session_id,id,id,review FROM topics WHERE review IS NOT NULL AND review != ''`);
  }
  try { d.exec("ALTER TABLE claims ADD COLUMN research_group TEXT"); } catch {}
  try { d.exec("ALTER TABLE claims ADD COLUMN aside INTEGER NOT NULL DEFAULT 0"); } catch {}
  try { d.exec("ALTER TABLE claims ADD COLUMN by_user INTEGER NOT NULL DEFAULT 0"); } catch {}
  try { d.exec("ALTER TABLE claims ADD COLUMN user_note TEXT NOT NULL DEFAULT ''"); } catch {}
  try { d.exec("ALTER TABLE claims ADD COLUMN check_score REAL"); } catch {}
  try {
    d.exec("ALTER TABLE sessions ADD COLUMN throttle TEXT NOT NULL DEFAULT ''");
  } catch {}
  try { d.exec("ALTER TABLE sessions ADD COLUMN audio_offset REAL NOT NULL DEFAULT 0"); } catch {}
  try { d.exec("ALTER TABLE sessions ADD COLUMN audio_file TEXT NOT NULL DEFAULT ''"); } catch {}
  try { d.exec("ALTER TABLE segments ADD COLUMN words TEXT"); } catch {}
  // Aufruf- und Ereignisprotokoll (lib/analytics.ts); übernimmt alte `usage`-Zeilen einmalig.
  safely(() => migrateAnalytics(d), undefined);
}

type Row = Record<string, unknown>;

function parseWords(raw: unknown): number[] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const w = JSON.parse(raw);
    return Array.isArray(w) ? w : undefined;
  } catch {
    return undefined;
  }
}

/** Übersichten im alten Format (vor den Abschnitten) gelten als nicht vorhanden. */
function parseOverview(raw: unknown): Session["overview"] {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const o = JSON.parse(raw);
    return Array.isArray(o?.sections) ? o : undefined;
  } catch {
    return undefined;
  }
}

function toSession(r: Row): Session {
  return {
    aiProfile: r.ai_profile ? upgradeModels(JSON.parse(String(r.ai_profile))) : undefined,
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
    reviewedUntil: (r.reviewed_until as number) ?? 0,
    profile: (r.profile as string) ?? "",
    focus: (r.focus as string) ?? "",
    overview: parseOverview(r.overview),
    contextNotes: (r.context_notes as string) ?? "",
    tabContext: ((r.tab_context as string) ?? "").split("\nSeite:", 1)[0],
    contextDossier: (r.context_dossier as string) ?? "",
    contextStatus: ((r.context_status as string) ?? "") as Session["contextStatus"],
    throttle: ((r.throttle as string) ?? "") as Session["throttle"],
    audioOffset: (r.audio_offset as number) ?? 0,
    audioFile: (r.audio_file as string) ?? "",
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
    checkScore: (r.check_score as number | null) ?? undefined,
    verdict: r.verdict as Verdict,
    confidence: (r.confidence as number) ?? null,
    reasoning: r.reasoning as string,
    finding: (r.finding as string) ?? "",
    userNote: (r.user_note as string) || undefined,
    byUser: r.by_user ? true : undefined,
    aside: r.aside ? true : undefined,
    sources: JSON.parse(r.sources as string),
    checkedAt: (r.checked_at as string) ?? null,
    position: r.position as number,
  };
}

export function getSnapshot(id: string): Snapshot | null {
  const d = db();
  const s = d.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row | undefined;
  if (!s) return null;
  const reviews = d.prepare("SELECT topic_id,review FROM historical_reviews WHERE session_id=? ORDER BY rowid").all(id);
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
      words: parseWords(r.words),
    })),
    topics: (d.prepare("SELECT * FROM topics WHERE session_id = ? ORDER BY position").all(id) as Row[]).map((r) => ({
      historicalReviews: reviews.filter(x => x.topic_id === r.id).map(x => JSON.parse(x.review as string)),
      id: r.id as string,
      title: r.title as string,
      summary: r.summary as string,
      position: r.position as number,
    })),
    contexts: d.prepare("SELECT * FROM conversation_contexts WHERE session_id=? ORDER BY at,rowid").all(id).map((r): ConversationContext => ({
      ownerId: r.owner_id as string, researchGroup: (r.research_group as string) || null, at: r.at as number,
      text: r.text as string, centralClaimId: r.central_claim_id as string | null, current: !!r.current,
    })),
    assessments: d.prepare("SELECT * FROM topic_assessments WHERE session_id=?").all(id).flatMap((r): TopicAssessment[] => {
      try { return [{ ...JSON.parse(r.data as string), ownerId: r.owner_id as string, researchGroup: (r.research_group as string) || null }]; } catch { return []; }
    }),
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
    .prepare("INSERT INTO sessions (id,title,source,source_url,audio_url,summary,status,created_at,mode,progress,cost_usd,analyzed_until,context_notes,ai_profile) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(s.id, s.title, s.source, s.sourceUrl, s.audioUrl, s.summary, s.status, s.createdAt, s.mode, s.progress, s.costUsd, s.analyzedUntil, s.contextNotes, s.aiProfile ? JSON.stringify(s.aiProfile) : null);
}

/** Das vollständige Rohtranskript ist auch beim Mitlaufen schon vorhanden. Nur der Runner liest es. */
export function savedTranscript(sid: string): RawSegment[] | undefined {
  const row = db().prepare("SELECT segments FROM episode_transcripts WHERE session_id = ?").get(sid);
  if (row) return JSON.parse(row.segments as string);
}

export function saveTranscript(sid: string, segments: RawSegment[]) {
  db().prepare("INSERT OR REPLACE INTO episode_transcripts (session_id, segments) VALUES (?, ?)").run(sid, JSON.stringify(segments));
}

export function deleteSession(id: string) {
  const d = db();
  for (const t of ["episode_transcripts", "live_runs", "speakers", "segments", "topics", "aspects", "claims", "conversation_contexts", "historical_reviews", "topic_assessments", "decisions"]) d.prepare(`DELETE FROM ${t} WHERE session_id = ?`).run(id);
  d.prepare("DELETE FROM comparisons WHERE sid = ?").run(id);
  d.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  removeEpisodeFile(id);
}

/** Schreibt eine Operation in die DB (ohne Event). */
export function persistOp(sessionId: string, op: Op) {
  const d = db();
  if (op.type === "interim") return; // flüchtig, nur für die Anzeige
  // Überschriebene Werte (altes Urteil, alter Fakttext, Nutzerkorrekturen …) vorher protokollieren.
  safely(() => opEvents(d, sessionId, op), undefined);
  switch (op.type) {
    case "add_segment": {
      const x = op.segment;
      d.prepare("INSERT INTO segments (id,session_id,speaker_id,start,end,text,source_speaker_id,kind,manual_speaker_id,words) VALUES (?,?,?,?,?,?,?,?,?,?)").run(x.id, sessionId, resolveSpeaker(getSnapshot(sessionId)!, voiceOf(x)), x.start, x.end, x.text, x.sourceSpeakerId ?? x.speakerId, x.kind ?? "conversation", x.manualSpeakerId ?? null, x.words?.length ? JSON.stringify(x.words) : null);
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
        `INSERT INTO claims (id,session_id,aspect_id,text,quote,speaker_id,start,segment_id,type,checkworthiness,verdict,confidence,reasoning,sources,checked_at,position,finding,source_speaker_id,by_user,manual_speaker_id,research_group,aside,check_score)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(c.id, sessionId, c.aspectId, c.text, c.quote, resolveSpeaker(getSnapshot(sessionId)!, voiceOf(c)), c.start, c.segmentId, c.type, c.checkworthiness, c.verdict, c.confidence, c.reasoning, JSON.stringify(c.sources), c.checkedAt, c.position, c.finding, c.sourceSpeakerId ?? c.speakerId, c.byUser ? 1 : 0, c.manualSpeakerId ?? null, c.researchGroup ?? "", c.aside ? 1 : 0, c.checkScore ?? null);
      break;
    }
    case "rename":
      d.prepare(`UPDATE ${op.kind === "topic" ? "topics" : "aspects"} SET title = ? WHERE id = ?`).run(op.title, op.id);
      break;
    case "conversation_context": {
      const c = op.context;
      d.prepare(`INSERT OR REPLACE INTO conversation_contexts (session_id,owner_id,research_group,at,text,central_claim_id,current)
        VALUES (?,?,?,?,?,?,?)`).run(sessionId, c.ownerId, c.researchGroup ?? "", c.at, c.text, c.centralClaimId, Number(c.current));
      break;
    }
    case "topic_assessment": {
      const { ownerId, researchGroup, ...data } = op.assessment;
      d.prepare("INSERT OR REPLACE INTO topic_assessments (session_id,owner_id,research_group,data) VALUES (?,?,?,?)")
        .run(sessionId, ownerId, researchGroup ?? "", JSON.stringify(data));
      break;
    }
    case "update_summary":
      d.prepare(`UPDATE ${op.kind === "session" ? "sessions" : op.kind === "topic" ? "topics" : "aspects"} SET summary = ? WHERE id = ?`).run(op.summary, op.id);
      break;
    case "merge_topics":
      d.exec("BEGIN IMMEDIATE");
      try {
        d.prepare("UPDATE aspects SET topic_id=? WHERE session_id=? AND topic_id=?").run(op.into, sessionId, op.from);
        d.prepare("UPDATE historical_reviews SET topic_id=? WHERE session_id=? AND topic_id=?").run(op.into, sessionId, op.from);
        d.prepare(`INSERT INTO conversation_contexts (session_id,owner_id,research_group,at,text,central_claim_id,current)
          SELECT session_id,?,'',at,text,central_claim_id,current FROM conversation_contexts
          WHERE session_id=? AND owner_id=? AND research_group=''
          ON CONFLICT(session_id,owner_id,research_group,at) DO UPDATE SET current=MAX(current,excluded.current)`)
          .run(op.into, sessionId, op.from);
        d.prepare("UPDATE sessions SET current_topic_id=? WHERE id=? AND current_topic_id=?").run(op.into, sessionId, op.from);
        d.prepare("DELETE FROM conversation_contexts WHERE session_id=? AND owner_id=? AND research_group=''").run(sessionId, op.from);
        d.prepare("DELETE FROM topics WHERE session_id=? AND id=?").run(sessionId, op.from);
        d.exec("COMMIT");
      } catch (error) { d.exec("ROLLBACK"); throw error; }
      break;
    case "move_aspect":
      d.prepare("UPDATE aspects SET topic_id = ? WHERE id = ?").run(op.topicId, op.aspectId);
      break;
    case "update_claim":
      d.prepare("UPDATE claims SET text = ?, quote = ?, checkworthiness = ?, check_score = NULL WHERE session_id = ? AND id = ?").run(op.text, op.quote, op.checkworthiness, sessionId, op.claimId);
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
      const cols: Record<string, string> = { status: "status", progress: "progress", costUsd: "cost_usd", analyzedUntil: "analyzed_until", reviewedUntil: "reviewed_until", profile: "profile", focus: "focus", overview: "overview", title: "title", summary: "summary", contextNotes: "context_notes", tabContext: "tab_context", contextDossier: "context_dossier", contextStatus: "context_status", throttle: "throttle", currentTopicId: "current_topic_id", audioOffset: "audio_offset", audioFile: "audio_file" };
      for (const [k, v] of Object.entries(op.patch)) if (cols[k] && v !== undefined) d.prepare(`UPDATE sessions SET ${cols[k]} = ? WHERE id = ?`).run(typeof v === "boolean" ? Number(v) : typeof v === "object" ? JSON.stringify(v) : v as string | number, sessionId);
      break;
    }
  }
}

/** Schreibt eine umgebaute Gliederung (Kontrolldurchgang) und schickt allen Ansichten den neuen Stand. */
export function saveStructure(sessionId: string, next: Snapshot, merges?: { from: string; into: string }[]) {
  const d = db();
  d.exec("BEGIN IMMEDIATE");
  try {
    // Umgehängte, zusammengeführte und neu gewichtete Fakten protokollieren (vor dem Überschreiben).
    safely(() => structureEvents(d, sessionId, next.claims, merges), undefined);
    const move = d.prepare("UPDATE claims SET aspect_id = ?, research_group = ?, aside = ? WHERE session_id = ? AND id = ?");
    for (const c of next.claims) move.run(c.aspectId, c.researchGroup ?? "", c.aside ? 1 : 0, sessionId, c.id);
    for (const [table, rows] of [["claims", next.claims], ["aspects", next.aspects], ["topics", next.topics]] as const) {
      const keep = new Set(rows.map((x) => x.id));
      const drop = d.prepare(`DELETE FROM ${table} WHERE session_id = ? AND id = ?`);
      for (const x of d.prepare(`SELECT id FROM ${table} WHERE session_id = ?`).all(sessionId) as { id: string }[]) {
        if (!keep.has(x.id)) drop.run(sessionId, x.id);
      }
    }
    d.prepare("DELETE FROM conversation_contexts WHERE session_id = ?").run(sessionId);
    const context = d.prepare("INSERT OR REPLACE INTO conversation_contexts (session_id,owner_id,research_group,at,text,central_claim_id,current) VALUES (?,?,?,?,?,?,?)");
    for (const c of next.contexts ?? []) context.run(sessionId, c.ownerId, c.researchGroup ?? "", c.at, c.text, c.centralClaimId, Number(c.current));
    d.prepare("UPDATE sessions SET current_topic_id = ? WHERE id = ?").run(next.session.currentTopicId ?? null, sessionId);
    d.exec("COMMIT");
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
  publishResync(sessionId);
}

/** Persistiert und verteilt eine Operation an alle offenen Ansichten. */
export function applyAndPublish(sessionId: string, op: Op) {
  persistOp(sessionId, op);
  publish(sessionId, op);
}

/** Wie applyAndPublish, aber als Korrektur des Nutzers protokolliert (Ereignisprotokoll). */
export function applyUserOp(sessionId: string, op: Op) {
  withCause({ actor: "user" }, () => applyAndPublish(sessionId, op));
}

// ---------------------------------------------------------------- Verbrauch

export interface UsageRow {
  purpose: "Kontrollgang" | "Gewichtung" | "Übersicht" | "Einordnung" | "Gliederung" | "Sprecherzuordnung" | "Faktencheck" | "Transkription" | "Recherche" | "Decisions";
  service: "Claude" | "Websuche" | "Deepgram";
  model: string;
  quantity: number;
  unit: "Tokens" | "Suchen" | "Minuten";
  usd: number;
}

/** Kennung des Builds; Prompts sind Code, deshalb ist sie zugleich die Prompt-Version. */
// Next ersetzt `process.env.APP_COMMIT` beim Build (next.config.ts); ohne Build bleibt es leer.
const APP_VERSION = process.env ? process.env.APP_COMMIT ?? "" : "";

function callContext(sessionId: string, plan?: Spend["plan"]) {
  const s = db().prepare("SELECT title, mode, throttle FROM sessions WHERE id = ?").get(sessionId) as { title: string; mode: string; throttle: string } | undefined;
  const st = plan ?? getSettings();
  const config = {
    ...(plan ? { routing: plan } : {}),
    checkQuality: st.checkQuality,
    threshold: plan?.threshold ?? ("autoCheckThreshold" in st ? st.autoCheckThreshold : undefined),
    useSubscription: st.useSubscription,
    useSubscriptionAux: st.useSubscriptionAux ?? st.useSubscription,
    apiFallback: "apiFallback" in st ? st.apiFallback : st.subscriptionApiFallback,
    throttle: s?.throttle ?? "",
  };
  const configKey = [
    st.checkQuality === "thorough" ? "Gründlich" : "Standard",
    `Schwelle ${config.threshold}`,
    plan ? plan.targets[0].via : st.useSubscription ? "Abo" : "API",
    plan?.custom ? plan.targets[0].model + " · " + plan.effort : "",
    s?.throttle === "on" ? "Bremse" : "",
  ].filter(Boolean).join(" · ");
  return { sessionTitle: s?.title ?? (sessionId ? "?" : "Ohne Folge"), sessionMode: s?.mode ?? "", config, configKey, version: APP_VERSION };
}

/** Bucht einen Claude-Aufruf ins Aufrufprotokoll (nie mit Ausnahme). */
export function recordClaudeCall(sessionId: string, stage: string, spends: Spend[], trace: { startedAt?: number; error?: unknown; refs?: CallRefs } = {}): string | undefined {
  return safely(() => recordCall(db(), { sessionId, stage, spends, startedAt: trace.startedAt, error: trace.error, refs: trace.refs, ...callContext(sessionId, spends.at(-1)?.plan ?? (trace.error as { plan?: Spend["plan"] })?.plan) }), undefined);
}

/** Älterer Weg für Einzelposten (heute nur noch Deepgram); jede Zeile wird ein Aufruf im Protokoll. */
export function recordUsage(sessionId: string, rows: UsageRow[]) {
  for (const r of rows) {
    if (!(r.usd > 0 || r.quantity > 0)) continue;
    if (r.service === "Deepgram") {
      safely(() => recordCall(db(), { sessionId, stage: r.purpose, deepgram: { model: r.model, minutes: r.quantity, usd: r.usd }, ...callContext(sessionId) }), undefined);
    } else {
      const abo = r.model.endsWith("(Abo)");
      const spend: Spend = r.unit === "Suchen"
        ? { model: abo ? "claude-websuche (Abo)" : "claude-websuche", tokens: 0, tokensUsd: 0, searches: r.quantity, searchUsd: r.usd }
        : { model: r.model, tokens: r.quantity, tokensUsd: r.usd, searches: 0, searchUsd: 0 };
      recordClaudeCall(sessionId, r.purpose, [spend]);
    }
  }
}

/**
 * Bisherige Claude-Kosten einer Folge (Tokens + Websuchen, ohne Deepgram), Grundlage der Kostenbremse.
 * Standard ist wie bisher der bezahlte Betrag. `throttleBasis: "list"` (vorbereitet, nicht in der
 * Oberfläche) rechnet stattdessen mit dem Listenpreis, also auch Abo-Aufrufe ein.
 */
export function claudeCostOf(sessionId: string, basis: "paid" | "list" = getSettings().throttleBasis ?? "paid"): number {
  const col = basis === "list" ? "COALESCE(p.list_usd, p.paid_usd)" : "p.paid_usd";
  const r = db().prepare(`SELECT COALESCE(SUM(${col}),0) usd FROM ai_call_parts p JOIN ai_calls c ON c.id = p.call_id WHERE c.session_id = ? AND p.service <> 'Deepgram'`).get(sessionId) as { usd: number };
  return r.usd;
}

/** Listenpreis aller Claude-Aufrufe einer Folge (Abo eingerechnet); `known` = Anteil mit bekanntem Listenpreis. */
export function claudeListCostOf(sessionId: string): { usd: number; complete: boolean } {
  const r = db().prepare(`SELECT COALESCE(SUM(p.list_usd),0) usd, COUNT(*) n, COUNT(p.list_usd) known FROM ai_call_parts p JOIN ai_calls c ON c.id = p.call_id WHERE c.session_id = ? AND p.service <> 'Deepgram'`).get(sessionId) as { usd: number; n: number; known: number };
  return { usd: r.usd, complete: r.n === r.known };
}

export interface UsageReport {
  totalUsd: number;
  byService: { service: string; model: string; unit: string; quantity: number; usd: number }[];
  byPurpose: { purpose: string; usd: number; calls: number; aboTokens: number }[];
  byDay: { day: string; usd: number }[];
  bySession: { id: string; title: string; usd: number; untracked: number; exists: boolean; parts: { purpose: string; usd: number }[] }[];
}

export interface SessionUsage {
  id: string;
  usd: number;
  claudeUsd: number;
  /** Listenpreis der Claude-Aufrufe (Abo eingerechnet); complete = für alle Aufrufe bekannt */
  claudeList: { usd: number; complete: boolean };
  untracked: number;
  byPurpose: { purpose: string; usd: number; calls: number; aboTokens: number }[];
  byService: { service: string; model: string; unit: string; quantity: number; usd: number }[];
}

/** Verbrauch einer einzelnen Folge, aufgeschlüsselt nach Zweck und Dienst. */
export function sessionUsage(sessionId: string): SessionUsage | null {
  const d = db();
  const s = d.prepare("SELECT cost_usd FROM sessions WHERE id = ?").get(sessionId) as { cost_usd: number } | undefined;
  const byPurpose = d.prepare("SELECT purpose, SUM(usd) usd, COUNT(DISTINCT call_id) calls, SUM(CASE WHEN unit='Tokens' AND model LIKE '% (Abo)' THEN quantity ELSE 0 END) aboTokens FROM usage_rows WHERE session_id = ? GROUP BY purpose ORDER BY usd DESC").all(sessionId) as SessionUsage["byPurpose"];
  const byService = d
    .prepare("SELECT service, model, unit, SUM(quantity) quantity, SUM(usd) usd FROM usage_rows WHERE session_id = ? GROUP BY service, model, unit ORDER BY usd DESC, quantity DESC")
    .all(sessionId) as SessionUsage["byService"];
  if (!s && !byPurpose.length) return null;
  const tracked = byPurpose.reduce((n, p) => n + p.usd, 0);
  const untracked = Math.max(0, (s?.cost_usd ?? 0) - tracked);
  return { id: sessionId, usd: tracked + untracked, claudeUsd: claudeCostOf(sessionId), claudeList: claudeListCostOf(sessionId), untracked, byPurpose, byService };
}

export function usageReport(): UsageReport {
  const d = db();
  const byService = d
    .prepare("SELECT service, model, unit, SUM(quantity) quantity, SUM(usd) usd FROM usage_rows GROUP BY service, model, unit ORDER BY usd DESC")
    .all() as UsageReport["byService"];
  const byPurpose = d.prepare("SELECT purpose, SUM(usd) usd, COUNT(DISTINCT call_id) calls, SUM(CASE WHEN unit='Tokens' AND model LIKE '% (Abo)' THEN quantity ELSE 0 END) aboTokens FROM usage_rows GROUP BY purpose ORDER BY usd DESC").all() as UsageReport["byPurpose"];
  const byDay = d.prepare("SELECT substr(at,1,10) day, SUM(usd) usd FROM usage_rows GROUP BY day ORDER BY day DESC LIMIT 30").all() as UsageReport["byDay"];
  // Sitzungen: erfasster Verbrauch plus Altbestand (vor der Aufschlüsselung nur als Summe gespeichert)
  const tracked = new Map(
    (d.prepare("SELECT session_id id, MAX(session_title) title, SUM(usd) usd FROM usage_rows GROUP BY session_id").all() as { id: string; title: string; usd: number }[]).map((r) => [r.id, r]),
  );
  const parts = new Map<string, { purpose: string; usd: number }[]>();
  for (const r of d.prepare("SELECT session_id id, purpose, SUM(usd) usd FROM usage_rows GROUP BY session_id, purpose ORDER BY usd DESC").all() as { id: string; purpose: string; usd: number }[]) {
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
