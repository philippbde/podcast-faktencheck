import type { Claim, ConversationContext, ConversationSubject, ConversationTopic, Op, Snapshot, TopicAssessment, Verdict } from "./types";

export function researchGroupKey(c: Claim) {
  return c.researchGroup ? JSON.stringify([c.aspectId, c.researchGroup]) : c.id;
}

/** Alte Folgen ohne Gruppenhinweis: nur klar benannte Quartalskennzahlen zusammenfassen. */
export function legacyReportTitle(text: string, type: Claim["type"]) {
  if (type !== "statistic" || !/quartal/i.test(text) || !/umsatz|wachstum|marge|cashflow|gewinn/i.test(text)) return;
  const subject = text.match(/^([\p{Lu}][\p{L}\d&.-]+) (?:meldete|berichtete|erzielte|wies|verzeichnete)\b/u)?.[1];
  if (subject && /jüngsten Quartal|Quartal vor dem jüngsten/i.test(text)) return subject + " · Quartalszahlen";
}

/**
 * Kennung der Live-Verbindung, aus der eine Stimme stammt: "" für die erste Verbindung
 * bzw. die Datei-Transkription, sonst das Kürzel aus „Weiter mithören“ (`<sid>_<run>_sp<n>`).
 */
export function speakerRun(sessionId: string, speakerId: string): string {
  const rest = speakerId.startsWith(`${sessionId}_`) ? speakerId.slice(sessionId.length + 1) : speakerId;
  const i = rest.lastIndexOf("_sp");
  return i > 0 ? rest.slice(0, i) : "";
}

/** Resolve direct links without depending on the order in which voices were merged. */
export function resolveSpeaker(s: Pick<Snapshot, "speakerAliases">, id: string): string {
  const seen = new Set<string>();
  while (s.speakerAliases?.[id] && !seen.has(id)) {
    seen.add(id);
    id = s.speakerAliases[id];
  }
  return id;
}

/** Stimme, aus der sich der angezeigte Sprecher ergibt: Nutzer-Zuordnung vor Erkennung. */
export function voiceOf(x: { speakerId: string; sourceSpeakerId?: string; manualSpeakerId?: string }) {
  return x.manualSpeakerId ?? x.sourceSpeakerId ?? x.speakerId;
}

/** Folge mit Player, deren Ansicht der Wiedergabe folgen kann: Episoden und die Demo mit Ton. */
export function followsPlayer(s: Pick<Snapshot, "session">) {
  return s.session.source === "episode" || (s.session.source === "demo" && !!(s.session.audioFile || s.session.audioUrl));
}

/** Applies a tree operation to a snapshot without mutating it. IDs stay stable. */
export function applyOp(s: Snapshot, op: Op): Snapshot {
  switch (op.type) {
    case "add_segment":
      return { ...s, interim: null, segments: [...s.segments, { ...op.segment, sourceSpeakerId: op.segment.sourceSpeakerId ?? op.segment.speakerId, speakerId: resolveSpeaker(s, voiceOf(op.segment)) }].sort((a, b) => a.start - b.start) };
    case "segment_kind":
      return { ...s, segments: s.segments.map((x) => x.id === op.id ? { ...x, kind: op.kind, quoted: op.kind === "clip" ? op.quoted || x.quoted || undefined : undefined } : x) };
    case "add_topic":
      return { ...s, topics: [...s.topics, op.topic] };
    case "add_aspect":
      return { ...s, aspects: [...s.aspects, op.aspect] };
    case "add_claim":
      return { ...s, claims: [...s.claims, { ...op.claim, sourceSpeakerId: op.claim.sourceSpeakerId ?? op.claim.speakerId, speakerId: resolveSpeaker(s, voiceOf(op.claim)) }] };
    case "rename":
      return op.kind === "topic"
        ? { ...s, topics: s.topics.map((t) => (t.id === op.id ? { ...t, title: op.title } : t)) }
        : { ...s, aspects: s.aspects.map((a) => (a.id === op.id ? { ...a, title: op.title } : a)) };
    case "conversation_context": {
      const entry = op.context;
      const previous = (s.contexts ?? []).filter(c => c.at !== entry.at || !sameSubject(c, entry));
      return { ...s, contexts: [...previous, entry] };
    }
    case "topic_assessment": {
      const a = op.assessment;
      return { ...s, assessments: [...(s.assessments ?? []).filter(x => !sameSubject(x, a)), a] };
    }
    case "update_summary":
      if (op.kind === "session") return { ...s, session: { ...s.session, summary: op.summary } };
      return op.kind === "topic"
        ? { ...s, topics: s.topics.map((t) => (t.id === op.id ? { ...t, summary: op.summary } : t)) }
        : { ...s, aspects: s.aspects.map((a) => (a.id === op.id ? { ...a, summary: op.summary } : a)) };
    case "merge_topics": {
      const remaining = (s.contexts ?? []).filter(c => c.ownerId !== op.from || c.researchGroup !== null);
      const contexts = new Map(remaining.map(c => [JSON.stringify([c.ownerId, c.researchGroup, c.at]), c]));
      for (const c of s.contexts ?? []) {
        if (c.ownerId !== op.from || c.researchGroup !== null) continue;
        const key = JSON.stringify([op.into, null, c.at]);
        const target = contexts.get(key);
        contexts.set(key, target ? { ...target, current: target.current || c.current } : { ...c, ownerId: op.into });
      }
      return {
        ...s,
        topics: s.topics.filter(t => t.id !== op.from).map(t => t.id === op.into ? {
          ...t, historicalReviews: [...(t.historicalReviews ?? []), ...(s.topics.find(x => x.id === op.from)?.historicalReviews ?? [])],
        } : t),
        contexts: [...contexts.values()],
        session: s.session.currentTopicId === op.from ? { ...s.session, currentTopicId: op.into } : s.session,
        aspects: s.aspects.map((a) => (a.topicId === op.from ? { ...a, topicId: op.into } : a)),
      };
    }
    case "move_aspect":
      return { ...s, aspects: s.aspects.map((a) => (a.id === op.aspectId ? { ...a, topicId: op.topicId } : a)) };
    case "update_claim":
      return { ...s, claims: s.claims.map((c) => (c.id === op.claimId ? { ...c, text: op.text, quote: op.quote, checkworthiness: op.checkworthiness, checkScore: undefined } : c)) };
    case "claim_note":
      return { ...s, claims: s.claims.map((c) => (c.id === op.claimId ? { ...c, userNote: op.note || undefined } : c)) };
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
    case "merge_speakers":
    case "unmerge_speaker": {
      const aliases = { ...(s.speakerAliases ?? {}) };
      const all = [...s.speakers, ...(s.mergedSpeakers ?? [])];
      if (op.type === "merge_speakers") {
        const into = resolveSpeaker(s, op.into);
        for (const id of op.from) if (id !== into && all.some((sp) => sp.id === id)) aliases[id] = into;
      } else {
        delete aliases[op.id];
      }
      const next = { speakerAliases: aliases };
      const remap = <T extends { speakerId: string; sourceSpeakerId?: string }>(x: T): T => ({
        ...x, sourceSpeakerId: x.sourceSpeakerId ?? x.speakerId,
        speakerId: resolveSpeaker(next, voiceOf(x)),
      });
      return {
        ...s,
        speakers: all.filter((sp) => !aliases[sp.id]).map((sp) => op.type === "unmerge_speaker" && sp.id === op.id ? { ...sp, guess: "" } : sp),
        mergedSpeakers: all.filter((sp) => aliases[sp.id]),
        segments: s.segments.map(remap),
        claims: s.claims.map(remap),
        // Interim text has no durable provenance; the next audio update restores it.
        interim: null,
        speakerAliases: aliases,
      };
    }
    case "set_segment_speaker": {
      const set = <T extends { speakerId: string; sourceSpeakerId?: string; manualSpeakerId?: string }>(x: T): T => {
        const y = { ...x, sourceSpeakerId: x.sourceSpeakerId ?? x.speakerId, manualSpeakerId: op.speakerId ?? undefined };
        return { ...y, speakerId: resolveSpeaker(s, voiceOf(y)) };
      };
      return {
        ...s,
        segments: s.segments.map((x) => (x.id === op.segmentId ? set(x) : x)),
        claims: s.claims.map((c) => (c.segmentId === op.segmentId ? set(c) : c)),
      };
    }
    case "speaker_guess":
      return { ...s, speakers: s.speakers.map((sp) => (sp.id === op.id ? { ...sp, guess: op.guess } : sp)) };
    case "add_speaker":
      return s.speakers.some((x) => x.id === op.speaker.id) || s.speakerAliases?.[op.speaker.id] ? s : { ...s, speakers: [...s.speakers, op.speaker] };
    case "session_meta":
      return { ...s, session: { ...s.session, ...op.patch } };
    case "interim":
      return { ...s, interim: op.text ? { text: op.text, speakerId: op.speakerId ? resolveSpeaker(s, op.speakerId) : null } : null };
  }
}

// ---------- Urteile ----------

export type Bucket = "ok" | "warn" | "bad" | "unsup" | "open" | "notCheckable";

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
    case "not_checkable":
      return "notCheckable";
    default:
      return "open";
  }
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  true: "Stimmt",
  partly: "Teilweise richtig",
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
  notCheckable: number;
  total: number;
}

export function stats(verdicts: Verdict[]): Stats {
  const st: Stats = { ok: 0, warn: 0, bad: 0, unsup: 0, open: 0, notCheckable: 0, total: verdicts.length };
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

/** Gemeinsame Definition für Übersicht, Filter und Export. */
export function isProblemVerdict(v: Verdict): boolean {
  return ["false", "misleading", "partly", "unsupported"].includes(v);
}

export function matches(c: Claim, f: Filter): boolean {
  if (f.speakerId && c.speakerId !== f.speakerId) return false;
  if (f.mode === "problems") return isProblemVerdict(c.verdict);
  if (f.mode === "open") return ["unchecked", "pending"].includes(c.verdict);
  return true;
}

// ---------- Selektoren ----------

export function aspectsOf(s: Snapshot, topicId: string) {
  return s.aspects.filter((a) => a.topicId === topicId).sort((a, b) => a.position - b.position);
}

export function claimsOfAspect(s: Snapshot, aspectId: string) {
  return s.claims.filter((c) => c.aspectId === aspectId).sort((a, b) => a.start - b.start);
}

export function subjectOf(s: Snapshot, c: Claim): ConversationSubject | undefined {
  const aspect = s.aspects.find(a => a.id === c.aspectId);
  if (aspect) return { ownerId: c.researchGroup ? aspect.id : aspect.topicId, researchGroup: c.researchGroup || null };
}

export function sameSubject(a: ConversationSubject, b: ConversationSubject) {
  return a.ownerId === b.ownerId && a.researchGroup === b.researchGroup;
}

export function contextAt(s: Snapshot, subject: ConversationSubject, through = Infinity) {
  return (s.contexts ?? []).reduce<ConversationContext | undefined>((latest, c) =>
    sameSubject(c, subject) && c.at <= through && (!latest || latest.at <= c.at) ? c : latest, undefined);
}

/** A highlighted claim must still point to its own words after corrections and tree moves. */
export function centralClaim(s: Snapshot, subject: ConversationSubject, ref: string | null | undefined) {
  if (!ref) return;
  const claim = s.claims.find(c => c.id === ref);
  if (!claim || claim.type === "opinion" || claim.type === "forecast" || claim.verdict === "not_checkable") return;
  const aspect = s.aspects.find(a => a.id === claim.aspectId);
  if (subject.researchGroup
    ? claim.aspectId !== subject.ownerId || claim.researchGroup !== subject.researchGroup
    : aspect?.topicId !== subject.ownerId) return;
  const quote = claim.quote?.trim().replace(/\s+/g, " ");
  const segment = s.segments.find(seg => seg.id === claim.segmentId);
  if (quote && segment?.text.replace(/\s+/g, " ").includes(quote)) return claim;
}

/** Fakten, die in die Einordnung eines Gesprächsthemas eingehen: das Wesentliche und geprüftes Beiwerk. */
export function assessedMembers(members: Claim[]) {
  return members.filter(c => c.verdict !== "not_checkable" && (!c.aside || (c.verdict !== "unchecked" && c.verdict !== "pending")));
}

export function assessmentOf(s: Snapshot, subject: ConversationSubject) {
  return s.assessments?.find(a => sameSubject(a, subject));
}

/** Neu einordnen, wenn Fakten dazukamen oder wegfielen oder neue Urteile vorliegen (nicht mitten in einer Prüfung). */
export function assessmentStale(a: TopicAssessment | undefined, members: Claim[]) {
  if (!a) return true;
  const ids = Object.keys(a.basis);
  if (ids.length !== members.length || members.some(c => !(c.id in a.basis))) return true;
  if (members.some(c => c.verdict === "pending")) return false;
  return members.some(c => a.basis[c.id] !== c.verdict);
}

export const isOpenClaim = (c: Claim) => c.verdict === "unchecked" && c.type !== "forecast" && c.type !== "opinion";

export function subjectKey(subject: ConversationSubject) {
  return JSON.stringify([subject.ownerId, subject.researchGroup]);
}

export function subjectTopicId(s: Snapshot, subject: ConversationSubject) {
  return subject.researchGroup ? s.aspects.find(a => a.id === subject.ownerId)?.topicId : subject.ownerId;
}

/** Ein Gesprächsthema hat in allen Ansichten denselben Titel, Kontext und Geltungsbereich. */
export function conversationTopic(s: Snapshot, subject: ConversationSubject, members: Claim[], through = Infinity): ConversationTopic | undefined {
  const topic = s.topics.find(t => t.id === subjectTopicId(s, subject));
  if (!topic) return;
  const entry = contextAt(s, subject, through);
  const claims = members.filter(c => {
    const owner = subjectOf(s, c);
    return c.start <= through && owner && sameSubject(subject, owner);
  });
  const central = centralClaim(s, subject, entry?.centralClaimId);
  return {
    ...subject, topicId: topic.id, title: subject.researchGroup || topic.title,
    context: entry?.text || (!subject.researchGroup && through === Infinity ? topic.summary : "") || "",
    central: central && claims.includes(central) ? central : undefined, members: claims,
  };
}

/** Build scope once, before pagination. Filters constrain the rows, reference, counts and action together. */
export function tickerAt(s: Snapshot, filter: Filter, essential: boolean, sort: SortMode, through = Infinity) {
  const cards = new Map<string, ConversationTopic>();
  const cardFor = (subject: ConversationSubject) => {
    const key = subjectKey(subject);
    const existing = cards.get(key);
    if (existing) return existing;
    const card = conversationTopic(s, subject, [], through);
    if (!card) return;
    cards.set(key, card);
    return card;
  };
  const heard = s.claims.filter(c => c.start <= through && c.verdict !== "not_checkable")
    .sort((a, b) => b.start - a.start || b.position - a.position);
  for (const c of heard) {
    if (!matches(c, filter) || (essential && ((s.session.profile ? c.aside : c.checkworthiness < 0.75) || c.type === "opinion" || c.type === "forecast"))) continue;
    const subject = subjectOf(s, c);
    const card = subject && cardFor(subject);
    if (card) card.members.push(c);
  }
  const last = heard[0];
  const focus = (s.contexts ?? []).reduce<ConversationContext | undefined>((latest, c) =>
    c.current && c.at <= through && (!latest || latest.at <= c.at) ? c : latest, undefined);
  let subject = last && subjectOf(s, last);
  if (focus && (!last || focus.at >= last.start)) subject = focus;
  if (!focus && through === Infinity) {
    const topicId = s.session.currentTopicId ?? (!last ? s.topics.at(-1)?.id : undefined);
    if (topicId && (!last || s.aspects.find(a => a.id === last.aspectId)?.topicId !== topicId)) {
      subject = { ownerId: topicId, researchGroup: null };
    }
  }
  let current = subject && cardFor(subject);
  if (current && !current.members.length && (essential || filter.speakerId || filter.mode !== "all")) {
    cards.delete(subjectKey(current));
    current = undefined;
  }
  for (const card of cards.values()) {
    const ref = contextAt(s, card, through)?.centralClaimId;
    const referenced = centralClaim(s, card, ref);
    if (referenced && card.members.includes(referenced)) card.central = referenced;
  }
  const history = [...cards.values()].filter(card => card !== current);
  if (sort === "critical") {
    const score = (card: ConversationTopic) => Math.max(0, ...card.members.map(c => severity(c.verdict)));
    history.sort((a, b) => score(b) - score(a));
  }
  return { current, history };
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

/** Anzeigename für einen Absatz: bei Einspielern die zitierte Person statt der erkannten Stimme. */
export function segmentSpeakerLabel(s: Snapshot, seg: { speakerId: string; kind?: string; quoted?: string }) {
  if (seg.kind === "clip") return seg.quoted ? `${seg.quoted} (Einspieler)` : "Einspieler";
  return speakerName(s, seg.speakerId);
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
  if (c.verdict === "pending") return c.finding; // alter Befund während einer erneuten Prüfung
  if (!hasResult(c)) return "";
  return c.finding || firstSentence(c.reasoning);
}

/** Was seit dem Schreiben der Übersicht dazugekommen ist (Beiwerk zählt nicht als neu). */
export function overviewDrift(s: Snapshot) {
  const basis = s.session.overview?.basis;
  if (!basis) return { claims: 0, results: 0 };
  return {
    claims: s.claims.filter((c) => !c.aside && !(c.id in basis)).length,
    results: s.claims.filter((c) => c.id in basis && basis[c.id] !== c.verdict && hasResult(c)).length,
  };
}

/** Hat die Folge genau ein Thema, überspringt die Oberfläche die Themenebene und zeigt direkt die Aspekte. */
export function singleTopic(s: Snapshot) {
  return s.topics.length === 1 ? s.topics[0] : null;
}

export interface Restructure {
  moves: { claimId: string; aspectId: string; researchGroup: string | null }[];
  merges: { from: string; into: string }[];
  contexts: { aspectId: string; researchGroup: string; text: string }[];
  weights?: { claimId: string; aside: boolean }[];
}

const checked = (c: Claim) => c.verdict !== "pending" && c.verdict !== "unchecked";
const own = (c: Claim) => !!c.byUser || !!c.userNote;

/**
 * Korrekturen des Kontrolldurchgangs: Fakten umhängen, Dubletten zusammenführen, Leergeräumtes entfernen.
 * `before` ist der Stand vor dem Durchgang; nur was er selbst geleert hat, verschwindet.
 */
export function restructure(s: Snapshot, plan: Restructure, before: Snapshot = s): Snapshot {
  const claims = new Map(s.claims.map((c) => [c.id, c]));
  const aspectIds = new Set(s.aspects.map((a) => a.id));
  const carried = new Map<string, string>();
  for (const m of plan.moves) {
    const c = claims.get(m.claimId);
    if (!c || !aspectIds.has(m.aspectId)) continue;
    const next = { ...c, aspectId: m.aspectId, researchGroup: m.researchGroup?.trim().slice(0, 120) || undefined };
    if (c.researchGroup && next.researchGroup) {
      carried.set(subjectKey({ ownerId: next.aspectId, researchGroup: next.researchGroup }), subjectKey({ ownerId: c.aspectId, researchGroup: c.researchGroup }));
    }
    claims.set(c.id, next);
  }
  const mergedInto = new Map<string, string>();
  for (const m of plan.merges) {
    let from = claims.get(m.from);
    let into = claims.get(m.into);
    if (!from || !into || from === into) continue;
    // Eine fertige Prüfung nie gegen eine offene tauschen, Eigenes des Nutzers nie entfernen.
    if (checked(from) && !checked(into)) [from, into] = [into, from];
    if (own(from) || (checked(from) && checked(into) && bucket(from.verdict) !== bucket(into.verdict))) continue;
    claims.delete(from.id);
    if (into.aside && !from.aside) claims.set(into.id, { ...into, aside: undefined });
    mergedInto.set(from.id, into.id);
  }
  for (const w of plan.weights ?? []) {
    const c = claims.get(w.claimId);
    // Selbst Markiertes ist nie Beiwerk.
    if (c && !c.byUser) claims.set(c.id, { ...c, aside: w.aside || undefined });
  }
  const left = [...claims.values()];
  const had = new Set(before.claims.map((c) => c.aspectId));
  const aspects = s.aspects.filter((a) => !had.has(a.id) || left.some((c) => c.aspectId === a.id));
  const hadAspects = new Set(before.aspects.map((a) => a.topicId));
  const topics = s.topics.filter((t) => !hadAspects.has(t.id) || !!t.historicalReviews?.length || aspects.some((a) => a.topicId === t.id));

  const groups = new Map<string, Claim[]>();
  for (const c of left) {
    if (!c.researchGroup) continue;
    const key = subjectKey({ ownerId: c.aspectId, researchGroup: c.researchGroup });
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const old = s.contexts ?? [];
  const contexts = old.filter((c) => c.researchGroup ? groups.has(subjectKey(c)) : topics.some((t) => t.id === c.ownerId));
  const latestEnd = (members: Claim[]) => Math.max(...members.map((c) => s.segments.find((x) => x.id === c.segmentId)?.end ?? c.start));
  for (const [key, members] of groups) {
    const { aspectId: ownerId, researchGroup } = members[0];
    const group = researchGroup!;
    if (!contexts.some((c) => subjectKey(c) === key)) {
      for (const c of old.filter((x) => subjectKey(x) === carried.get(key))) contexts.push({ ...c, ownerId, researchGroup: group });
    }
    const given = plan.contexts.find((c) => c.aspectId === ownerId && c.researchGroup.trim() === group);
    if (!given?.text.trim()) continue;
    const at = latestEnd(members);
    const same = contexts.findIndex((c) => subjectKey(c) === key && c.at === at);
    const entry = { ownerId, researchGroup: group, at, text: given.text.trim(), centralClaimId: contexts[same]?.centralClaimId ?? null, current: contexts[same]?.current ?? false };
    if (same >= 0) contexts[same] = entry;
    else contexts.push(entry);
  }

  const current = s.session.currentTopicId;
  return {
    ...s,
    claims: left,
    aspects,
    topics,
    contexts: contexts.map((c) => c.centralClaimId && mergedInto.has(c.centralClaimId) ? { ...c, centralClaimId: mergedInto.get(c.centralClaimId)! } : c),
    session: { ...s.session, currentTopicId: topics.some((t) => t.id === current) ? current : undefined },
  };
}

/** Der Gesprächsstrang, bei dem das Gespräch zuletzt war. */
export function currentThread(s: Pick<Snapshot, "topics" | "aspects" | "claims" | "contexts">) {
  const latest = (s.contexts ?? []).reduce<ConversationContext | undefined>((a, c) => c.current && (!a || a.at <= c.at) ? c : a, undefined);
  const last = [...s.claims].sort((a, b) => b.start - a.start)[0];
  const aspectId = latest?.researchGroup ? latest.ownerId : last?.aspectId;
  const group = latest ? latest.researchGroup : last?.researchGroup ?? null;
  const aspect = s.aspects.find((a) => a.id === aspectId) ?? s.aspects.find((a) => a.topicId === latest?.ownerId);
  return aspect && { topic: s.topics.find((t) => t.id === aspect.topicId), aspect, group: group || null, text: latest?.text ?? "" };
}
