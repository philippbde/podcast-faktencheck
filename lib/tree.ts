import type { Claim, Op, Snapshot, Verdict } from "./types";

/**
 * Kennung der Live-Verbindung, aus der eine Stimme stammt: "" für die erste Verbindung
 * bzw. die Datei-Transkription, sonst das Kürzel aus „Weiter mithören“ (`<sid>_<run>_sp<n>`).
 */
export function speakerRun(sessionId: string, speakerId: string): string {
  const rest = speakerId.startsWith(`${sessionId}_`) ? speakerId.slice(sessionId.length + 1) : speakerId;
  const i = rest.lastIndexOf("_sp");
  return i > 0 ? rest.slice(0, i) : "";
}

/** Applies a tree operation to a snapshot without mutating it. IDs stay stable. */
export function applyOp(s: Snapshot, op: Op): Snapshot {
  switch (op.type) {
    case "add_segment":
      return { ...s, interim: null, segments: [...s.segments, op.segment].sort((a, b) => a.start - b.start) };
    case "add_topic":
      return { ...s, topics: [...s.topics, op.topic] };
    case "add_aspect":
      return { ...s, aspects: [...s.aspects, op.aspect] };
    case "add_claim":
      return { ...s, claims: [...s.claims, op.claim] };
    case "rename":
      return op.kind === "topic"
        ? { ...s, topics: s.topics.map((t) => (t.id === op.id ? { ...t, title: op.title } : t)) }
        : { ...s, aspects: s.aspects.map((a) => (a.id === op.id ? { ...a, title: op.title } : a)) };
    case "update_summary":
      if (op.kind === "session") return { ...s, session: { ...s.session, summary: op.summary } };
      return op.kind === "topic"
        ? { ...s, topics: s.topics.map((t) => (t.id === op.id ? { ...t, summary: op.summary } : t)) }
        : { ...s, aspects: s.aspects.map((a) => (a.id === op.id ? { ...a, summary: op.summary } : a)) };
    case "merge_topics":
      return {
        ...s,
        topics: s.topics.filter((t) => t.id !== op.from),
        aspects: s.aspects.map((a) => (a.topicId === op.from ? { ...a, topicId: op.into } : a)),
      };
    case "move_aspect":
      return { ...s, aspects: s.aspects.map((a) => (a.id === op.aspectId ? { ...a, topicId: op.topicId } : a)) };
    case "set_check":
      return {
        ...s,
        claims: s.claims.map((c) =>
          c.id === op.claimId
            ? { ...c, verdict: op.verdict, confidence: op.confidence, reasoning: op.reasoning, finding: op.finding, sources: op.sources, checkedAt: op.checkedAt }
            : c,
        ),
      };
    case "rename_speaker":
      return { ...s, speakers: s.speakers.map((sp) => (sp.id === op.id ? { ...sp, name: op.name } : sp)) };
    case "merge_speakers": {
      const from = new Set(op.from.filter((x) => x !== op.into));
      const map = (id: string) => (from.has(id) ? op.into : id);
      const aliases = { ...(s.speakerAliases ?? {}) };
      for (const [k, v] of Object.entries(aliases)) if (from.has(v)) aliases[k] = op.into;
      for (const f of from) aliases[f] = op.into;
      return {
        ...s,
        speakers: s.speakers.filter((x) => !from.has(x.id)),
        segments: s.segments.map((x) => (from.has(x.speakerId) ? { ...x, speakerId: op.into } : x)),
        claims: s.claims.map((x) => (from.has(x.speakerId) ? { ...x, speakerId: op.into } : x)),
        interim: s.interim && s.interim.speakerId ? { ...s.interim, speakerId: map(s.interim.speakerId) } : s.interim,
        speakerAliases: aliases,
      };
    }
    case "speaker_guess":
      return { ...s, speakers: s.speakers.map((sp) => (sp.id === op.id ? { ...sp, guess: op.guess } : sp)) };
    case "add_speaker":
      return s.speakers.some((x) => x.id === op.speaker.id) || s.speakerAliases?.[op.speaker.id] ? s : { ...s, speakers: [...s.speakers, op.speaker] };
    case "session_meta":
      return { ...s, session: { ...s.session, ...op.patch } };
    case "interim":
      return { ...s, interim: op.text ? { text: op.text, speakerId: op.speakerId } : null };
  }
}

// ---------- Urteile ----------

export type Bucket = "ok" | "warn" | "bad" | "unsup" | "open";

export function bucket(v: Verdict): Bucket {
  switch (v) {
    case "true":
      return "ok";
    case "partly":
    case "misleading":
      return "warn";
    case "false":
      return "bad";
    case "unsupported":
      return "unsup";
    default:
      return "open";
  }
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  true: "Stimmt",
  partly: "Teilweise",
  misleading: "Irreführend",
  false: "Falsch",
  unsupported: "Unbelegt",
  pending: "Wird geprüft",
  unchecked: "Ungeprüft",
  not_checkable: "Nicht prüfbar",
};

export interface Stats {
  ok: number;
  warn: number;
  bad: number;
  unsup: number;
  open: number;
  total: number;
}

export function stats(verdicts: Verdict[]): Stats {
  const st: Stats = { ok: 0, warn: 0, bad: 0, unsup: 0, open: 0, total: verdicts.length };
  for (const v of verdicts) st[bucket(v)]++;
  return st;
}

/** Höher = kritischer. */
export function severity(v: Verdict): number {
  return { false: 5, misleading: 4, partly: 3, unsupported: 2, pending: 1, unchecked: 1, true: 0, not_checkable: -1 }[v];
}

export function statsSeverity(st: Stats): number {
  return st.bad * 100 + st.warn * 10 + st.unsup;
}

// ---------- Filter ----------

export type FilterMode = "all" | "problems" | "open";
export type SortMode = "time" | "critical";

export interface Filter {
  mode: FilterMode;
  speakerId: string | null;
}

export function matches(c: Claim, f: Filter): boolean {
  if (f.speakerId && c.speakerId !== f.speakerId) return false;
  if (f.mode === "problems") return ["false", "misleading", "partly"].includes(c.verdict);
  if (f.mode === "open") return ["unchecked", "pending", "unsupported"].includes(c.verdict);
  return true;
}

// ---------- Selektoren ----------

export function aspectsOf(s: Snapshot, topicId: string) {
  return s.aspects.filter((a) => a.topicId === topicId).sort((a, b) => a.position - b.position);
}

export function claimsOfAspect(s: Snapshot, aspectId: string) {
  return s.claims.filter((c) => c.aspectId === aspectId).sort((a, b) => a.start - b.start);
}

export function claimsOfTopic(s: Snapshot, topicId: string) {
  const ids = new Set(aspectsOf(s, topicId).map((a) => a.id));
  return s.claims.filter((c) => ids.has(c.aspectId)).sort((a, b) => a.start - b.start);
}

export function topicsSorted(s: Snapshot) {
  return [...s.topics].sort((a, b) => a.position - b.position);
}

export function firstStart(claims: Claim[]) {
  return claims.length ? Math.min(...claims.map((c) => c.start)) : Infinity;
}

export function speakerName(s: Snapshot, id: string) {
  const sp = s.speakers.find((x) => x.id === id);
  return sp ? sp.name || sp.label : "?";
}

export function fmtTime(sec: number) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const ss = Math.floor(sec % 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(ss)}` : `${m}:${pad(ss)}`;
}

export function newId(prefix: string) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Erster Satz eines Textes (Fallback für die Kernerkenntnis älterer Prüfungen). */
export function firstSentence(t: string): string {
  // Satzende = . ! ? gefolgt von Leerzeichen + Großbuchstabe; kurze Abkürzungen (z. B., ca.) überspringen
  const re = /[.!?](?=\s+[A-ZÄÖÜ„"])/g;
  for (let m; (m = re.exec(t)); ) {
    const head = t.slice(0, m.index + 1);
    if (head.length >= 30 && !/\b(z|ca|bzw|u|d|v|Mio|Mrd|Nr|Dr|St)\.$/.test(head)) return head.trim();
  }
  return t.trim();
}

const RESULT_VERDICTS = new Set<Verdict>(["true", "partly", "misleading", "false", "unsupported"]);
export const hasResult = (c: Claim) => RESULT_VERDICTS.has(c.verdict);

/** Was die Prüfung ergeben hat – in einem Satz. Leer, solange nicht geprüft. */
export function findingOf(c: Claim): string {
  if (!hasResult(c)) return "";
  return c.finding || firstSentence(c.reasoning);
}

/** Hat die Folge genau ein Thema, überspringt die Oberfläche die Themenebene und zeigt direkt die Aspekte. */
export function singleTopic(s: Snapshot) {
  return s.topics.length === 1 ? s.topics[0] : null;
}
