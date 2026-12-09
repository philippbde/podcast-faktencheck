import { analyzeSpeakers, analyzeChunk, checkClaim, checkClaims, friendlyError, researchContext, type Analysis, type Spend } from "./claude";
import { applyAndPublish, claudeCostOf, getSnapshot, recordUsage, type UsageRow } from "./db";
import { listenerCount, publish } from "./bus";
import { bootedAt, statsOf, traceAnalysis, traceAudio, traceCall } from "./debugstats";
import { DEEPGRAM_USD_PER_MIN, DeepgramLive, transcribeUrl, type RawSegment } from "./deepgram";
import { stricter } from "./checklevels";
import { getSettings } from "./settings";
import { topicStatement, currentTopic, claimsOfTopic, newId, researchGroupKey, speakerRun, resolveSpeaker } from "./tree";
import type { Claim, Op, Segment, Session } from "./types";

/**
 * Pro Session ein Runner im Serverprozess. Er nimmt Transkript-Abschnitte entgegen,
 * schiebt sie in Fenstern durch die Claude-Gliederung und reiht prüfwürdige Fakten ein.
 */
interface Runner {
  sessionId: string;
  controller: AbortController;
  /** transkribiert, aber noch nicht analysiert */
  backlog: Segment[];
  /** schon ins Transkript geschrieben (Live: sofort, vor der Analyse) */
  shown: Set<string>;
  /** Analyse darf bis hierhin laufen (Mitlauf-Modus: Player-Position) */
  gate: number;
  busy: boolean;
  ended: boolean;
  live?: DeepgramLive;
  lastAnalysis: number;
  /** Live: nach einem Gliederungsfehler erst ab diesem Zeitpunkt erneut versuchen */
  retryAt?: number;
  /** Für die Aktivitätsanzeige */
  analyzingSince?: number;
  lastAudioAt?: number;
  timer?: ReturnType<typeof setInterval>;
}

const g = globalThis as unknown as { __runners?: Map<string, Runner>; __checkQ?: CheckQueue; __prevChecks?: Map<string, Extract<Op, { type: "set_check" }>>; __checkJobs?: Map<string, { sid: string; startedAt: number; controller: AbortController; group?: string }> };
const runners = (g.__runners ??= new Map());
const failedRunners: Map<string, Runner> = ((g as typeof g & { __failedRunners?: Map<string, Runner> }).__failedRunners ??= new Map());

export function runnerOf(id: string) {
  return runners.get(id);
}

function emit(sid: string, op: Op) {
  applyAndPublish(sid, op);
}

function bumpCost(sid: string, usd: number) {
  if (!usd) return;
  const s = getSnapshot(sid);
  if (s) emit(sid, { type: "session_meta", patch: { costUsd: s.session.costUsd + usd } });
}

/** Claude-Verbrauch (Tokens + Websuchen) erfassen und der Folge anrechnen. */
function addClaudeCost(sid: string, purpose: "Gliederung" | "Sprecherzuordnung" | "Faktencheck" | "Recherche", spends: Spend[] = [], trace?: { startedAt?: number; error?: unknown }) {
  const abo = spends.some((x) => x.model.endsWith("(Abo)"));
  const api = spends.some((x) => !x.model.endsWith("(Abo)"));
  traceCall(sid, {
    at: Date.now(),
    purpose,
    models: [...new Set(spends.map((x) => x.model))],
    via: abo && api ? "API+Abo" : abo ? "Abo" : api ? "API" : "–",
    ms: trace?.startedAt ? Date.now() - trace.startedAt : null,
    tokens: spends.reduce((n, x) => n + x.tokens, 0),
    usd: spends.reduce((n, x) => n + x.tokensUsd + x.searchUsd, 0),
    searches: spends.reduce((n, x) => n + x.searches, 0),
    error: trace?.error === undefined ? undefined : trace.error instanceof Error ? trace.error.message : String(trace.error),
  });
  const rows: UsageRow[] = [];
  for (const x of spends) {
    rows.push({ purpose, service: "Claude", model: x.model, quantity: x.tokens, unit: "Tokens", usd: x.tokensUsd });
    if (x.searches) rows.push({ purpose, service: "Websuche", model: x.model.endsWith("(Abo)") ? "Claude-Websuche (Abo)" : "Claude-Websuche", quantity: x.searches, unit: "Suchen", usd: x.searchUsd });
  }
  recordUsage(sid, rows);
  bumpCost(sid, rows.reduce((n, r) => n + r.usd, 0));
  maybeThrottle(sid);
}

// ---------------------------------------------------------------- Kostenbremse

/** Ab diesen Claude-Kosten (Tokens + Websuche) pro Folge wird sparsamer geprüft. */
export const THROTTLE_CLAUDE_USD = 2;

/** Was für diese Folge gerade gilt: Schwelle für automatische Checks und ob Opus erlaubt ist. */
export function effectiveCheck(session: Pick<Session, "throttle">) {
  const st = getSettings();
  if (session.throttle !== "on") return { threshold: st.autoCheckThreshold, forceFast: false };
  return { threshold: stricter(st.autoCheckThreshold), forceFast: true };
}

/** Würde die Bremse überhaupt etwas ändern? (Bei „Das Wichtigste“ + Sonnet nicht.) */
function throttleChangesSomething() {
  const st = getSettings();
  return stricter(st.autoCheckThreshold) !== st.autoCheckThreshold || st.checkQuality === "thorough";
}

function maybeThrottle(sid: string) {
  const s = getSnapshot(sid);
  if (!s || s.session.source === "demo" || s.session.throttle !== "") return;
  if (claudeCostOf(sid) < THROTTLE_CLAUDE_USD || !throttleChangesSomething()) return;
  emit(sid, { type: "session_meta", patch: { throttle: "on" } });
  // Wartende automatische Checks, die jetzt unter der Schwelle liegen, zurück auf „ungeprüft“
  const { threshold } = effectiveCheck({ throttle: "on" });
  const keep: typeof q.waiting = [];
  for (const job of q.waiting) {
    const c = job.sid === sid && job.auto ? s.claims.find((x) => x.id === job.claimId) : undefined;
    if (c && c.checkworthiness < threshold) {
      emit(sid, { type: "set_check", claimId: c.id, verdict: "unchecked", confidence: null, reasoning: "", finding: "", sources: [], checkedAt: null });
    } else keep.push(job);
  }
  q.waiting = keep;
}

/** „Rückgängig“: Bremse für diese Folge aufheben und ausgelassene Checks nachholen. */
export function undoThrottle(sid: string): number {
  const s = getSnapshot(sid);
  if (!s || s.session.throttle !== "on") return 0;
  emit(sid, { type: "session_meta", patch: { throttle: "undone" } });
  return backlogFor(sid, getSettings().autoCheckThreshold);
}

function addDeepgramCost(sid: string, minutes: number, kind: "prerecorded" | "streaming") {
  const usd = minutes * DEEPGRAM_USD_PER_MIN[kind];
  recordUsage(sid, [{ purpose: "Transkription", service: "Deepgram", model: kind === "streaming" ? "Nova-3 live" : "Nova-3 Datei", quantity: minutes, unit: "Minuten", usd }]);
  bumpCost(sid, usd);
}

function meta(sid: string, patch: Partial<Pick<Session, "status" | "progress" | "analyzedUntil" | "title" | "summary" | "contextNotes" | "contextDossier" | "contextStatus">>) {
  emit(sid, { type: "session_meta", patch });
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Deepgram-Sprechernummer → Sprecher der Session (legt ihn beim ersten Auftreten an). */
function speakerFor(sid: string, n: number, run = ""): string {
  const id = run ? `${sid}_${run}_sp${n}` : `${sid}_sp${n}`;
  const s = getSnapshot(sid)!;
  // Vom Nutzer zusammengelegt: neue Sätze gleich der Zielperson zuordnen
  const alias = s.speakerAliases?.[id];
  if (alias) return id;
  if (!s.speakers.some((x) => x.id === id)) {
    // Nach „Weiter mithören“ fortlaufend weiterzählen (C, D, …), statt alte Buchstaben zu wiederholen.
    const i = run || n < 0 ? s.speakers.length + Object.keys(s.speakerAliases ?? {}).length : n;
    emit(sid, { type: "add_speaker", speaker: { id, label: n < 0 ? "Unbekannte Stimme" : `Sprecher ${LETTERS[i % 26]}`, name: null, color: i % 4 } });
  }
  return id;
}

function toSegments(sid: string, raw: RawSegment[], run = ""): Segment[] {
  return raw.filter((r) => r.text.trim()).map((r) => ({ id: newId("seg"), speakerId: speakerFor(sid, r.speaker, run), start: r.start, end: r.end, text: r.text.trim() }));
}

// ---------------------------------------------------------------- Analyse-Fenster

/** Wie viel Transkript (Sekunden) Claude auf einmal bekommt. */
// Sekunden Gespräch pro Gliederungsschritt. Beim Hören früh beginnen und regelmäßig nachziehen.
const WINDOW = { complete: 240, follow: 30, live: 25 };
const FIRST_LISTENING_WINDOW = 12;

async function pump(r: Runner) {
  if (r.controller.signal.aborted) return;
  // Im Mitlauf-Modus darf fertiges Transkript auch während Recherche/Gliederung erscheinen.
  if (getSnapshot(r.sessionId)?.session.mode === "follow") {
    for (const seg of r.backlog) {
      if (seg.end <= r.gate && !r.shown.has(seg.id)) {
        r.shown.add(seg.id);
        emit(r.sessionId, { type: "add_segment", segment: seg });
      }
    }
  }
  if (r.busy || r.controller.signal.aborted) return;
  r.busy = true;
  try {
    for (;;) {
      r.controller.signal.throwIfAborted();
      const s = getSnapshot(r.sessionId);
      if (!s) return;
      if (r.retryAt && Date.now() < r.retryAt) break;
      const ready = r.backlog.filter((x) => x.end <= r.gate);
      if (!ready.length) break;
      const span = ready[ready.length - 1].end - ready[0].start;
      const listening = s.session.mode !== "complete";
      const win = listening && !s.topics.length ? FIRST_LISTENING_WINDOW : WINDOW[s.session.mode];
      // Warten, bis ein Fenster voll ist – außer alles ist da oder es ist länger nichts passiert.
      const allIn = r.ended && ready.length === r.backlog.length;
      const stale = Date.now() - r.lastAnalysis > (listening ? 20_000 : 60_000);
      if (span < win && !allIn && !stale) break;
      const take: Segment[] = [];
      for (const x of ready) {
        if (take.length && x.end - take[0].start > win * 1.25) break;
        take.push(x);
      }
      r.backlog = r.backlog.slice(take.length);
      for (const seg of take) if (!r.shown.has(seg.id)) {
        r.shown.add(seg.id);
        emit(r.sessionId, { type: "add_segment", segment: seg });
      }
      meta(r.sessionId, { progress: s.session.mode === "complete" ? `Gliedere … ${fmtMin(take[take.length - 1].end)}` : "Gliedere …" });
      r.analyzingSince = Date.now();
      try {
        await runAnalysis(r.sessionId, take, false, r.controller.signal);
        r.controller.signal.throwIfAborted();
        r.retryAt = undefined;
      } catch (e) {
        r.analyzingSince = undefined;
        if (r.controller.signal.aborted) throw e;
        r.backlog = [...take, ...r.backlog];
        // Live nicht abbrechen: Transkript läuft weiter, die Gliederung holt den Abschnitt später nach.
        if (s.session.mode !== "live" || r.ended) throw e;
        r.retryAt = Date.now() + 60_000;
        meta(r.sessionId, { progress: `Gliederung pausiert – ${friendlyError(e)} Das Transkript läuft weiter; neuer Versuch in einer Minute.` });
        break;
      }
      r.analyzingSince = undefined;
      r.lastAnalysis = Date.now();
      meta(r.sessionId, { analyzedUntil: take[take.length - 1].end, progress: s.session.mode === "live" && !r.ended ? "Höre zu …" : "" });
    }
    if (r.ended && !r.backlog.length) await finish(r);
  } catch (e) {
    if (!r.controller.signal.aborted) fail(r.sessionId, e);
  } finally {
    r.busy = false;
  }
}

function fmtMin(sec: number) {
  return `${Math.floor(sec / 60)} min`;
}

async function runAnalysis(sid: string, segs: Segment[], final: boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  // Läuft ein Rechercheauftrag, erst dessen Ergebnis abwarten (höchstens 2 Minuten)
  const pending = researches.get(sid);
  if (pending) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      await Promise.race([pending.promise, new Promise<void>((resolve, reject) => {
        timer = setTimeout(resolve, 120_000);
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
      })]);
    } finally {
      clearTimeout(timer);
      if (abort) signal.removeEventListener("abort", abort);
    }
  }
  signal.throwIfAborted();
  const s = getSnapshot(sid)!;
  segs = segs.map((seg) => s.segments.find((x) => x.id === seg.id) ?? seg);
  const before = s.segments.filter((x) => !segs.some((y) => y.id === x.id) && x.start < (segs[0]?.start ?? Infinity)).slice(-4);
  let res: { analysis: Analysis; cost: Spend[] };
  const t0 = Date.now();
  const audioSec = segs.length ? segs[segs.length - 1].end - segs[0].start : 0;
  try {
    res = await analyzeChunk(s, segs, before, final, signal);
  } catch (e) {
    addClaudeCost(sid, "Gliederung", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e });
    traceAnalysis(sid, { at: Date.now(), ms: Date.now() - t0, segments: segs.length, audioSec, error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
  addClaudeCost(sid, "Gliederung", res.cost, { startedAt: t0 });
  traceAnalysis(sid, { at: Date.now(), ms: Date.now() - t0, segments: segs.length, audioSec });
  signal.throwIfAborted();
  applyAnalysis(sid, res.analysis, segs);
}

/** Übersetzt Claudes Antwort in Baum-Operationen. Unbekannte IDs werden still ignoriert. */
function applyAnalysis(sid: string, an: Analysis, segs: Segment[]) {
  const s = getSnapshot(sid)!;
  const topicIds = new Set(s.topics.map((t) => t.id));
  const aspectIds = new Set(s.aspects.map((a) => a.id));
  const refs = new Map<string, string>();
  const resolveTopic = (x: string) => (topicIds.has(x) ? x : refs.get(x));
  const resolveAspect = (x: string) => (aspectIds.has(x) ? x : refs.get(x));

  let tPos = s.topics.length ? Math.max(...s.topics.map((t) => t.position)) + 1 : 0;
  for (const t of an.new_topics) {
    const id = newId("t");
    refs.set(t.ref, id);
    topicIds.add(id);
    emit(sid, { type: "add_topic", topic: { id, title: t.title, summary: t.summary, position: tPos++ } });
  }
  const aCount = new Map<string, number>();
  for (const a of s.aspects) aCount.set(a.topicId, (aCount.get(a.topicId) ?? 0) + 1);
  for (const a of an.new_aspects) {
    const topicId = resolveTopic(a.topic);
    if (!topicId) continue;
    const id = newId("a");
    refs.set(a.ref, id);
    aspectIds.add(id);
    const pos = aCount.get(topicId) ?? 0;
    aCount.set(topicId, pos + 1);
    emit(sid, { type: "add_aspect", aspect: { id, topicId, title: a.title, summary: a.summary, position: pos } });
  }

  const threshold = effectiveCheck(s.session).threshold;
  let cPos = s.claims.length;
  const toCheck: string[] = [];
  for (const c of an.claims) {
    const aspectId = resolveAspect(c.aspect);
    if (!aspectId) continue;
    const seg = segs.find((x) => x.id === c.segment_id) ?? s.segments.find((x) => x.id === c.segment_id);
    const checkable = c.type !== "opinion" && c.type !== "forecast";
    const auto = checkable && c.checkworthiness >= threshold;
    const claim: Claim = {
      id: newId("c"),
      aspectId,
      researchGroup: c.research_group?.trim().slice(0, 120) || undefined,
      text: c.text,
      quote: c.quote,
      speakerId: seg?.speakerId ?? segs[0]?.speakerId ?? "",
      sourceSpeakerId: seg?.sourceSpeakerId ?? seg?.speakerId ?? segs[0]?.sourceSpeakerId ?? segs[0]?.speakerId,
      manualSpeakerId: seg ? seg.manualSpeakerId : segs[0]?.manualSpeakerId,
      start: seg?.start ?? segs[0]?.start ?? 0,
      segmentId: seg?.id ?? null,
      type: c.type,
      checkworthiness: Math.max(0, Math.min(1, c.checkworthiness)),
      verdict: auto ? "pending" : checkable ? "unchecked" : "not_checkable",
      confidence: null,
      reasoning: "",
      finding: "",
      sources: [],
      checkedAt: null,
      position: cPos++,
    };
    emit(sid, { type: "add_claim", claim });
    if (auto) toCheck.push(claim.id);
  }
  // Später präzisierte Fakten (z. B. „die 85 Prozent beziehe ich auf humanoide Roboter“): Text nachschärfen und neu prüfen
  const recheck: string[] = [];
  for (const u of an.claim_updates ?? []) {
    const c = s.claims.find((x) => x.id === u.id);
    if (!c || c.byUser || !u.text.trim() || u.text.trim() === c.text) continue;
    const checkworthiness = Math.max(0, Math.min(1, u.checkworthiness));
    emit(sid, { type: "update_claim", claimId: c.id, text: u.text.trim(), quote: u.quote || c.quote, checkworthiness });
    const checkable = c.type !== "opinion" && c.type !== "forecast";
    const wasChecked = c.verdict !== "unchecked" && c.verdict !== "not_checkable";
    if (checkable && (wasChecked || checkworthiness >= threshold)) recheck.push(c.id);
  }

  for (const r of an.renames) {
    if (topicIds.has(r.id)) emit(sid, { type: "rename", kind: "topic", id: r.id, title: r.title });
    else if (aspectIds.has(r.id)) emit(sid, { type: "rename", kind: "aspect", id: r.id, title: r.title });
  }
  for (const item of an.topic_theses ?? []) {
    const topicId = resolveTopic(item.topic);
    const thesis = item.statement.trim();
    if (topicId && topicIds.has(topicId) && thesis) emit(sid, { type: "topic_thesis", topicId, thesis });
  }
  for (const u of an.summaries) {
    const id = resolveTopic(u.id) ?? resolveAspect(u.id);
    if (id) emit(sid, { type: "update_summary", kind: topicIds.has(id) ? "topic" : "aspect", id, summary: u.summary });
  }
  for (const m of an.move_aspects) {
    const a = resolveAspect(m.aspect);
    const t = resolveTopic(m.topic);
    if (a && t) emit(sid, { type: "move_aspect", aspectId: a, topicId: t });
  }
  for (const m of an.merge_topics) {
    const from = resolveTopic(m.from);
    const into = resolveTopic(m.into);
    if (from && into && from !== into) {
      emit(sid, { type: "merge_topics", from, into });
      topicIds.delete(from);
    }
  }
  const currentId = an.current_topic ? resolveTopic(an.current_topic) : undefined;
  if (currentId && topicIds.has(currentId) && currentId !== s.session.currentTopicId) {
    emit(sid, { type: "session_meta", patch: { currentTopicId: currentId } });
  }
  applySpeakerAnalysis(sid, an);
  const fresh = getSnapshot(sid)!;
  if (an.episode_summary) emit(sid, { type: "update_summary", kind: "session", id: sid, summary: an.episode_summary });
  if (an.episode_title && /^(Live-Mitschnitt|Episode)\b/.test(fresh.session.title)) meta(sid, { title: an.episode_title });

  for (const id of toCheck) queueCheck(sid, id, false, true);
  for (const id of recheck) queueCheck(sid, id, true, true);
  const current = getSnapshot(sid)!;
  const through = segs.at(-1)?.end ?? Infinity;
  for (const job of q.waiting) {
    if (job.sid !== sid || job.until === undefined) continue;
    const c = current.claims.find(x => x.id === job.claimId);
    if (!c || through >= job.until || current.claims.some(x => x.start > c.start && x.start <= through && researchGroupKey(x) !== job.group)) {
      job.until = undefined;
    }
  }
  scheduleSummary(sid);
  drain();
}

function applySpeakerAnalysis(sid: string, an: Pick<Analysis, "speaker_names" | "speaker_matches" | "segment_kinds">) {
  const s = getSnapshot(sid)!;
  for (const item of an.segment_kinds ?? []) {
    if (s.segments.some((x) => x.id === item.segment_id)) emit(sid, { type: "segment_kind", id: item.segment_id, kind: item.kind, quoted: item.quoted ?? undefined });
  }
  const fresh = getSnapshot(sid)!;
  for (const n of an.speaker_names) {
    if (n.speaker_id.endsWith("_sp-1")) continue;
    const sp = fresh.speakers.find((x) => x.id === n.speaker_id);
    if (sp && !sp.name && n.name.trim()) emit(sid, { type: "rename_speaker", id: sp.id, name: n.name.trim() });
  }
  // Apply contextual matches automatically, preserving the raw voice for undo.
  for (const m of an.speaker_matches) {
    if (m.speaker_id.endsWith("_sp-1") || m.same_as.endsWith("_sp-1")) continue;
    const current = getSnapshot(sid)!; // user corrections during analysis take precedence
    const sp = current.speakers.find((x) => x.id === m.speaker_id);
    const target = resolveSpeaker(current, m.same_as);
    if (!sp || sp.guess === "" || !speakerRun(sid, sp.id) || target === sp.id) continue;
    const t = current.speakers.find((x) => x.id === target);
    if (!t || speakerRun(sid, t.id) === speakerRun(sid, sp.id)) continue;
    const first = (id: string) => Math.min(...current.segments.filter((x) => x.speakerId === id).map((x) => x.start));
    if (first(t.id) >= first(sp.id)) continue;
    // Tragen beide Stimmen schon verschiedene Namen, nicht eigenmächtig zusammenlegen, sondern vorschlagen.
    const label = (x: typeof sp) => (x.name ?? "").trim().toLowerCase();
    // Einspieler-Stimmen gehören nie zu einem Gesprächspartner.
    if ((label(sp) === "einspieler") !== (label(t) === "einspieler")) continue;
    // Spricht in einer Verbindung mehr als eine Stimme nennenswert, darf nicht alles bei derselben Person landen:
    // sonst wird ein Gespräch zu einem Monolog. Deepgram teilt eine Person manchmal auf, daher reicht eine andere Person.
    const words = (id: string) =>
      current.segments.filter((x) => (x.sourceSpeakerId ?? x.speakerId) === id).reduce((n, x) => n + x.text.split(/\s+/).filter(Boolean).length, 0);
    const others = [...current.speakers, ...(current.mergedSpeakers ?? [])].filter(
      (x) => x.id !== sp.id && speakerRun(sid, x.id) === speakerRun(sid, sp.id) && words(x.id) >= 30,
    );
    if (words(sp.id) >= 30 && others.length && others.every((x) => resolveSpeaker(current, x.id) === target)) continue;
    if (label(sp) && label(t) && label(sp) !== label(t) && !["werbung", "disclaimer", "einspieler"].includes(label(sp))) {
      emit(sid, { type: "speaker_guess", id: sp.id, guess: t.id });
      continue;
    }
    // Keep an identified person's name when the earlier voice is still unnamed.
    if (!t.name && sp.name && !["Werbung", "Disclaimer", "Einspieler"].includes(sp.name)) {
      emit(sid, { type: "rename_speaker", id: t.id, name: sp.name });
    }
    emit(sid, { type: "merge_speakers", from: [sp.id], into: t.id });
  }
}

const speakerRepairs = new Set<string>();
export async function reassignSpeakers(sid: string) {
  if (speakerRepairs.has(sid)) throw new Error("Sprecher werden bereits neu zugeordnet.");
  const s = getSnapshot(sid);
  if (!s) throw new Error("Folge nicht gefunden.");
  if (!s.segments.length) throw new Error("Noch kein Transkript vorhanden.");
  speakerRepairs.add(sid);
  const t0 = Date.now();
  try {
    const result = await analyzeSpeakers(s);
    addClaudeCost(sid, "Sprecherzuordnung", result.cost, { startedAt: t0 });
    if (getSnapshot(sid)) applySpeakerAnalysis(sid, result.analysis);
  } catch (e) {
    addClaudeCost(sid, "Sprecherzuordnung", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e });
    throw e;
  } finally { speakerRepairs.delete(sid); }
}

async function finish(r: Runner) {
  if (!runners.has(r.sessionId)) return;
  clearInterval(r.timer);
  const s = getSnapshot(r.sessionId);
  if (!s) return;
  if (s.topics.length) {
    meta(r.sessionId, { progress: "Abschluss-Durchlauf …" });
    try {
      await runAnalysis(r.sessionId, [], true, r.controller.signal);
    } catch (e) {
      if (r.controller.signal.aborted) return;
      console.error("[pipeline] Abschluss fehlgeschlagen", e);
    }
  }
  if (r.controller.signal.aborted) return;
  releaseChecks(r.sessionId);
  meta(r.sessionId, { status: "done", progress: "" });
  if (runners.get(r.sessionId) === r) runners.delete(r.sessionId);
}

function fail(sid: string, e: unknown) {
  releaseChecks(sid);
  const msg = friendlyError(e);
  console.error("[pipeline]", sid, e);
  const r = runners.get(sid);
  if (r) {
    failedRunners.set(sid, r);
    r.controller.abort();
    clearInterval(r.timer);
    r.live?.cancel();
    runners.delete(sid);
  }
  emit(sid, { type: "session_meta", patch: { status: "error", progress: msg }, error: msg });
}

function makeRunner(sid: string): Runner {
  failedRunners.delete(sid);
  const r: Runner = { sessionId: sid, controller: new AbortController(), backlog: [], shown: new Set(), gate: Infinity, busy: false, ended: false, lastAnalysis: Date.now() };
  runners.set(sid, r);
  // Im Live-Betrieb regelmäßig nachsehen, ob ein Fenster voll ist.
  r.timer = setInterval(() => void pump(r), 2_000);
  return r;
}

// ---------------------------------------------------------------- Episode

export async function startEpisode(sid: string, resume = false) {
  const s = getSnapshot(sid);
  if (!s?.session.audioUrl) throw new Error("Keine Audio-Adresse");
  const r = makeRunner(sid);
  if (s.session.mode === "follow") r.gate = 0;
  meta(sid, { status: "running", progress: "Transkribiere die Folge … (dauert meist unter einer Minute)" });
  try {
    const { segments, duration } = await transcribeUrl(s.session.audioUrl, r.controller.signal);
    r.controller.signal.throwIfAborted();
    addDeepgramCost(sid, duration / 60, "prerecorded");
    if (!segments.length) throw new Error("Im Audio wurde keine Sprache erkannt.");
    const remaining = resume ? segments.filter((seg) => seg.end > s.session.analyzedUntil) : segments;
    r.backlog = remaining.map((raw) => s.segments.find((seg) => seg.start === raw.start && seg.end === raw.end && seg.text === raw.text.trim()) ?? toSegments(sid, [raw])[0]).filter((seg): seg is Segment => !!seg);
    if (resume) r.shown = new Set(s.segments.map((seg) => seg.id));
    r.ended = true;
    meta(sid, { progress: s.session.mode === "follow" ? "Bereit – starte den Player, die Analyse läuft mit." : "Gliedere …" });
    void pump(r);
  } catch (e) {
    if (!r.controller.signal.aborted) fail(sid, e);
  }
}

/** Mitlauf-Modus: der Player meldet seine Position. Claude analysiert bis knapp voraus. */
export function setPlayhead(sid: string, t: number) {
  const r = runners.get(sid);
  if (!r) return;
  r.gate = Math.max(r.gate, t + 120);
  void pump(r);
}

/** Nach Aufladen/Verbindungsfehlern fehlende Arbeit fortsetzen, erfolgreiche Ergebnisse behalten. */
export function retrySession(sid: string, playhead = 0) {
  const s = getSnapshot(sid);
  if (!s || s.session.source === "demo") throw new Error("Folge nicht gefunden.");
  if (s.session.contextStatus === "error" && s.session.contextNotes) startResearch(sid, s.session.contextNotes);
  let r = runners.get(sid);
  if (s.session.status === "error" && !r) {
    const previous = failedRunners.get(sid);
    failedRunners.delete(sid);
    if (s.session.source === "episode" && (!previous || !previous.ended)) {
      // Nach einem Server-Neustart ggf. noch nicht gespeicherten Rest der Datei wiederherstellen.
      void startEpisode(sid, true);
      r = runners.get(sid);
    } else {
      r = makeRunner(sid);
      r.backlog = [...new Map([...s.segments, ...(previous?.backlog ?? [])]
        .filter((seg) => seg.end > (s.session.analyzedUntil ?? 0)).map((seg) => [seg.id, seg])).values()].sort((a, b) => a.start - b.start);
      r.shown = new Set(s.segments.map((seg) => seg.id));
      r.ended = true;
      r.gate = previous?.gate ?? Infinity;
      meta(sid, { status: "running", progress: "Setze die Auswertung fort …" });
    }
  }
  if (r) {
    r.retryAt = undefined;
    if (s.session.mode === "follow") r.gate = Math.max(r.gate, playhead + 120);
    void pump(r);
  }
  let queued = 0;
  for (const c of s.claims) {
    if (c.verdict === "unchecked" && c.reasoning.startsWith("Prüfung fehlgeschlagen:") && !busyClaim(c.id)) {
      enqueueCheck(sid, c.id);
      queued++;
    }
  }
  return queued;
}

// ---------------------------------------------------------------- Live

export function startLive(sid: string) {
  const old = runners.get(sid);
  if (old?.live && !old.live.closed) return old;
  const r = old ?? makeRunner(sid);
  r.ended = false;
  let offset = 0;
  const s = getSnapshot(sid)!;
  if (s.segments.length) offset = Math.max(...s.segments.map((x) => x.end)) + 1;
  // Deepgram zählt Stimmen in jeder Live-Verbindung neu ab 0. Damit Stimme 0 nach „Weiter mithören“
  // nicht dem alten Sprecher A zugeschlagen wird, bekommt jede weitere Verbindung ein eigenes Kürzel.
  const run = s.segments.length ? Date.now().toString(36).slice(-5) : "";
  r.live = new DeepgramLive(
    (raw) => {
      if (r.controller.signal.aborted) return;
      const segs = toSegments(sid, raw.map((x) => ({ ...x, start: x.start + offset, end: x.end + offset })), run);
      // Live: Text sofort zeigen, die Gliederung folgt im nächsten Analysefenster.
      for (const seg of segs) {
        r.shown.add(seg.id);
        emit(sid, { type: "add_segment", segment: seg });
      }
      r.backlog.push(...segs);
      void pump(r);
    },
    (msg) => { if (!r.controller.signal.aborted) fail(sid, new Error(msg)); },
    (text, sp) => {
      if (r.controller.signal.aborted) return;
      // Vorläufige Sprecher-IDs können noch wechseln: keine dauerhaften Stimmen dafür anlegen.
      const id = sp === null ? null : run ? `${sid}_${run}_sp${sp}` : `${sid}_sp${sp}`;
      const snap = getSnapshot(sid);
      // Auch zusammengelegte Stimmen sind bekannt; applyOp löst sie auf die Person auf.
      const known = id && (snap?.speakers.some((x) => x.id === id) || !!snap?.speakerAliases?.[id]);
      publish(sid, { type: "interim", text, speakerId: known ? id : null });
    },
  );
  meta(sid, { status: "running", progress: "Höre zu …" });
  return r;
}

export function pushLiveAudio(sid: string, chunk: ArrayBuffer) {
  const r = runners.get(sid);
  if (!r?.live || r.live.closed) throw new Error("Keine aktive Aufnahme");
  r.live.send(chunk);
  r.lastAudioAt = Date.now();
  traceAudio(sid, chunk.byteLength);
}

export function stopLive(sid: string) {
  const r = runners.get(sid);
  if (!r) return;
  if (r.live) {
    const minutes = (Date.now() - r.live.startedAt) / 60_000;
    addDeepgramCost(sid, minutes, "streaming");
  }
  meta(sid, { progress: "Werte die letzten Sätze aus …" });
  // Erst wenn Deepgram alles geliefert hat, den Rest analysieren und abschließen.
  void (r.live?.finish() ?? Promise.resolve()).then(() => {
    if (r.controller.signal.aborted) return;
    r.ended = true;
    void pump(r);
  });
}

// ---------------------------------------------------------------- Faktencheck-Warteschlange

interface CheckQueue {
  /** auto = von der Prüfstufe ausgelöst (nicht per Klick) */
  waiting: { sid: string; claimId: string; auto?: boolean; group?: string; until?: number; topicId?: string }[];
  running: number;
  active: Set<string>;
}
const q: CheckQueue = (g.__checkQ ??= { waiting: [], running: 0, active: new Set() });
const checkJobs = (g.__checkJobs ??= new Map());
const busyClaim = (id: string) => q.active.has(id) || q.waiting.some((x) => x.claimId === id);
const PARALLEL = 3;
/** Letzter erfolgreicher Befund je Fakt: bleibt erhalten, falls eine erneute Prüfung fehlschlägt. */
const prevChecks: Map<string, Extract<Op, { type: "set_check" }>> = (g.__prevChecks ??= new Map());

export function enqueueCheck(sid: string, claimId: string, markPending = true, auto = false) {
  queueCheck(sid, claimId, markPending, auto);
  const waiting = q.waiting.find(job => job.sid === sid && job.claimId === claimId);
  if (waiting) {
    waiting.until = undefined;
    if (!auto) {
      waiting.group = undefined;
      waiting.auto = false;
    }
  }
  drain();
}

function releaseChecks(sid: string) {
  for (const job of q.waiting) if (job.sid === sid) job.until = undefined;
  drain();
}

export function enqueueGroup(sid: string, claimId: string) {
  const s = getSnapshot(sid);
  const anchor = s?.claims.find(c => c.id === claimId);
  if (!s || !anchor?.researchGroup) return;
  const group = researchGroupKey(anchor);
  for (const c of s.claims) {
    if (researchGroupKey(c) !== group || c.verdict !== "unchecked") continue;
    queueCheck(sid, c.id, true, false);
  }
  for (const job of q.waiting) if (job.sid === sid && job.group === group) {
    job.until = undefined;
    job.auto = false;
  }
  drain();
}

/** Ein manueller Themenauftrag bündelt ausschließlich die angeforderten offenen Aussagen. */
export function enqueueTopic(sid: string, topicId: string, requested: Set<string>) {
  const snapshot = getSnapshot(sid);
  if (!snapshot) return 0;
  const group = JSON.stringify(["topic-check", topicId]);
  let count = 0;
  for (const c of claimsOfTopic(snapshot, topicId)) {
    if (!requested.has(c.id) || c.type === "opinion" || c.type === "forecast") continue;
    if (c.verdict === "unchecked") queueCheck(sid, c.id, true, false);
    const job = q.waiting.find(x => x.sid === sid && x.claimId === c.id);
    if (!job) continue;
    job.auto = false;
    job.until = undefined;
    job.group = group;
    count++;
  }
  drain();
  return count;
}

function queueCheck(sid: string, claimId: string, markPending: boolean, auto: boolean) {
  if (busyClaim(claimId)) return;
  const c = getSnapshot(sid)?.claims.find(x => x.id === claimId);
  if (!c) return;
  if (markPending) {
    if (c.verdict !== "pending" && c.verdict !== "unchecked") {
      prevChecks.set(claimId, { type: "set_check", claimId, verdict: c.verdict, confidence: c.confidence, reasoning: c.reasoning.split("\n\n⚠ Die erneute Prüfung")[0], finding: c.finding, sources: c.sources, checkedAt: c.checkedAt });
    }
    // Bisherigen Befund sichtbar lassen, bis das neue Ergebnis da ist (ohne alten Fehlerhinweis)
    const keep = c.verdict !== "unchecked";
    emit(sid, keep
      ? { type: "set_check", claimId, verdict: "pending", confidence: c.confidence, reasoning: c.reasoning.split("\n\n⚠ Die erneute Prüfung")[0], finding: c.finding, sources: c.sources, checkedAt: c.checkedAt }
      : { type: "set_check", claimId, verdict: "pending", confidence: null, reasoning: "", finding: "", sources: [], checkedAt: null });
  }
  const group = c.researchGroup ? researchGroupKey(c) : undefined;
  const collecting = group && auto && runners.has(sid);
  q.waiting.push({ sid, claimId, auto, group, until: collecting ? c.start + 45 : undefined });
}

export function noteClaim(sid: string, claimId: string, note: string) {
  emit(sid, { type: "claim_note", claimId, note: note.trim().slice(0, 1500) });
}

const USER_TOPIC = "Von dir hinzugefügt";

/** Nutzer markiert eine Transkriptstelle zur Prüfung. Gibt es dazu schon einen Fakt, wird er wiederverwendet. */
export function addUserClaim(sid: string, segmentId: string, text?: string): { claimId: string; existing: boolean } | null {
  const s = getSnapshot(sid);
  const seg = s?.segments.find((x) => x.id === segmentId);
  if (!s || !seg) return null;
  const known = s.claims.find((c) => c.segmentId === segmentId);
  if (known) {
    if (known.verdict === "unchecked") enqueueCheck(sid, known.id);
    return { claimId: known.id, existing: true };
  }
  // Zum Aspekt der zeitlich nächsten erkannten Aussage (max. 2 Minuten entfernt); sonst ins Sammelthema
  const near = s.claims
    .filter((c) => !c.aspectId.endsWith("_user_aspect") && Math.abs(c.start - seg.start) <= 120)
    .sort((a, b) => Math.abs(a.start - seg.start) - Math.abs(b.start - seg.start))[0];
  const aspectId = near?.aspectId ?? ensureUserAspect(sid);
  const claimText = (text?.trim() || seg.text).slice(0, 600);
  const claim: Claim = {
    id: newId("c"),
    aspectId,
    text: claimText,
    quote: seg.text,
    speakerId: seg.speakerId,
    sourceSpeakerId: seg.sourceSpeakerId ?? seg.speakerId,
    manualSpeakerId: seg.manualSpeakerId,
    start: seg.start,
    segmentId: seg.id,
    // Typ nur grob: mit Zahl eine Statistik, sonst eine Tatsachenbehauptung
    type: /\d/.test(claimText) ? "statistic" : "historical",
    checkworthiness: 1,
    verdict: "pending",
    confidence: null,
    reasoning: "",
    finding: "",
    sources: [],
    checkedAt: null,
    byUser: true,
    position: s.claims.length,
  };
  emit(sid, { type: "add_claim", claim });
  enqueueCheck(sid, claim.id, false);
  return { claimId: claim.id, existing: false };
}

function ensureUserAspect(sid: string): string {
  const s = getSnapshot(sid)!;
  const topicId = `${sid}_user_topic`;
  const aspectId = `${sid}_user_aspect`;
  if (!s.topics.some((t) => t.id === topicId)) {
    emit(sid, { type: "add_topic", topic: { id: topicId, title: USER_TOPIC, summary: "Aussagen, die du selbst zur Prüfung markiert hast.", position: s.topics.length } });
  }
  if (!s.aspects.some((a) => a.id === aspectId)) {
    emit(sid, { type: "add_aspect", aspect: { id: aspectId, topicId, title: "Eigene Prüfaufträge", summary: "", position: 0 } });
  }
  return aspectId;
}

const summaryId = (topicId: string) => "summary:" + topicId;

export function followTopicCheck(sid: string, enabled: boolean) {
  emit(sid, { type: "session_meta", patch: { followTopicCheck: enabled } });
  if (enabled) {
    scheduleSummary(sid, true);
    drain();
  } else {
    q.waiting = q.waiting.filter(job => job.sid !== sid || !job.topicId);
    for (const [id, job] of checkJobs) if (job.sid === sid && id.startsWith("summary:")) job.controller.abort();
  }
}

function scheduleSummary(sid: string, retry = false) {
  const s = getSnapshot(sid);
  if (!s?.session.followTopicCheck || s.session.source === "demo") return;
  const topic = currentTopic(s);
  q.waiting = q.waiting.filter(job => job.sid !== sid || !job.topicId || job.topicId === topic?.id);
  if (!topic) return;
  const statement = topicStatement(s, topic);
  if (!statement) return;
  if (topic.review?.statement === statement && !(retry && topic.review.verdict === "unchecked")) return;
  const claimId = summaryId(topic.id);
  if (!busyClaim(claimId)) q.waiting.push({ sid, claimId, topicId: topic.id });
}

async function runSummary(sid: string, topicId: string, signal: AbortSignal) {
  const s = getSnapshot(sid);
  if (!s?.session.followTopicCheck || signal.aborted) return;
  const topic = s.topics.find(t => t.id === topicId);
  if (!topic) return;
  const statement = topicStatement(s, topic);
  if (!statement) return;
  const facts = claimsOfTopic(s, topicId);
  const recent = facts.slice(-8);
  const anchor = recent.at(-1);
  const id = summaryId(topicId);
  const claim: Claim = {
    id, text: statement, quote: recent.map(c => c.quote).join(" … ").slice(0, 2800),
    userNote: "Prüfe die inhaltliche Gesamtaussage des Themas anhand der Quellen. Unterscheide belegbare Kernaussage, Deutung und offene Punkte.",
    aspectId: anchor?.aspectId ?? "", start: anchor?.start ?? 0, segmentId: null, speakerId: "",
    type: "historical", checkworthiness: 1, verdict: "unchecked", confidence: null,
    reasoning: "", finding: "", sources: [], checkedAt: null, position: 0,
  };
  const startedAt = Date.now();
  try {
    const { result, cost } = await checkClaim({ ...s, claims: [...s.claims, claim] }, id, effectiveCheck(s.session).forceFast, signal);
    addClaudeCost(sid, "Faktencheck", cost, { startedAt });
    if (!signal.aborted) emit(sid, { type: "topic_review", topicId, review: { ...result, statement, checkedAt: new Date().toISOString() } });
  } catch (error) {
    addClaudeCost(sid, "Faktencheck", (error as { cost?: Spend[] }).cost, { startedAt, error });
    if (!signal.aborted) emit(sid, { type: "topic_review", topicId, review: {
      statement, verdict: "unchecked", finding: "", reasoning: friendlyError(error), sources: [], checkedAt: null,
    } });
  }
}

function drain() {
  while (q.running < PARALLEL && q.waiting.length) {
    const activeJobs = [...checkJobs.values()];
    const index = q.waiting.findIndex(job => job.until === undefined && !q.active.has(job.claimId) &&
      !activeJobs.some(active => job.group && active.sid === job.sid && active.group === job.group));
    if (index < 0) break;
    const [job] = q.waiting.splice(index, 1);
    const siblings = job.group ? q.waiting.filter(x => x.sid === job.sid && x.group === job.group).slice(0, 7) : [];
    q.waiting = q.waiting.filter(x => !siblings.includes(x));
    const ids = [job, ...siblings].map(x => x.claimId);
    q.running++;
    const controller = new AbortController();
    for (const id of ids) {
      q.active.add(id);
      checkJobs.set(id, { sid: job.sid, startedAt: Date.now(), controller, group: job.group });
    }
    const work = job.topicId ? runSummary(job.sid, job.topicId, controller.signal) : runCheck(job.sid, ids, controller.signal);
    void work.finally(() => {
      q.running--;
      for (const id of ids) {
        q.active.delete(id);
        checkJobs.delete(id);
      }
      if (job.topicId && !controller.signal.aborted) scheduleSummary(job.sid);
      drain();
    });
  }
}

async function runCheck(sid: string, ids: string[], signal: AbortSignal) {
  const s = getSnapshot(sid);
  if (!s) return;
  const t0 = Date.now();
  const fast = effectiveCheck(s.session).forceFast;
  try {
    const { results, cost } = ids.length > 1 ? await checkClaims(s, ids, fast, signal)
      : await checkClaim(s, ids[0], fast, signal).then(({ result, cost }) => ({ results: new Map([[ids[0], result]]), cost }));
    addClaudeCost(sid, "Faktencheck", cost, { startedAt: t0 });
    if (signal.aborted) return;
    for (const [claimId, result] of results) {
      const original = s.claims.find(c => c.id === claimId)!;
      const latest = getSnapshot(sid)?.claims.find(c => c.id === claimId);
      if (!latest) continue;
      if (original.text !== latest.text || original.quote !== latest.quote || original.userNote !== latest.userNote) {
        // Die nächste Runde startet nach Freigabe der aktiven Gruppe im finally des Jobs.
        q.waiting.push({ sid, claimId, group: latest.researchGroup ? researchGroupKey(latest) : undefined });
        continue;
      }
      prevChecks.delete(claimId);
      emit(sid, { type: "set_check", claimId, ...result, checkedAt: new Date().toISOString() });
    }
  } catch (e) {
    addClaudeCost(sid, "Faktencheck", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e });
    if (signal.aborted) return;
    const msg = friendlyError(e);
    console.error("[check]", ids, e);
    for (const id of ids) restoreCheck(sid, id, msg);
  }
}

function restoreCheck(sid: string, claimId: string, msg: string) {
  const prev = prevChecks.get(claimId);
  prevChecks.delete(claimId);
  if (prev) {
    // Bisherigen Befund samt Quellen behalten und nur den Fehler daneben vermerken
    emit(sid, { ...prev, reasoning: `${prev.reasoning}\n\n⚠ Die erneute Prüfung ist fehlgeschlagen (${msg}). Oben steht der Stand der letzten erfolgreichen Prüfung.`.trim() });
    return;
  }
  emit(sid, { type: "set_check", claimId, verdict: "unchecked", confidence: null, reasoning: `Prüfung fehlgeschlagen: ${msg}`, finding: "", sources: [], checkedAt: null });
}

/** Nach einem Server-Neustart hängen gebliebene Zustände aufräumen. */
export function recoverStale(sid: string) {
  if (runners.has(sid)) return;
  const s = getSnapshot(sid);
  if (!s || s.session.source === "demo") return;
  if (s.session.status === "running") meta(sid, { status: "error", progress: "Unterbrochen (Server wurde neu gestartet)." });
  for (const c of s.claims) if (c.verdict === "pending" && !busyClaim(c.id)) queueCheck(sid, c.id, false, true);
  scheduleSummary(sid);
  releaseChecks(sid);
}

/** Live-Session abschließen – mit laufender Aufnahme wie „Stopp“, sonst sofort. */
export function endLive(sid: string) {
  const r = runners.get(sid);
  if (r) return stopLive(sid);
  meta(sid, { status: "done", progress: "" });
}

/** Laufende Verarbeitung abbrechen (vor dem Löschen). */
export function cancelSession(sid: string) {
  failedRunners.delete(sid);
  // Drop waiting work before aborting active requests, whose cleanup drains the queue.
  q.waiting = q.waiting.filter((x) => x.sid !== sid);
  for (const job of checkJobs.values()) if (job.sid === sid) job.controller.abort();
  researches.get(sid)?.controller.abort();
  const r = runners.get(sid);
  if (r) {
    r.controller.abort();
    clearInterval(r.timer);
    r.live?.cancel();
    runners.delete(sid);
  }
}

/**
 * Nach dem Hochstufen von „Automatisch prüfen“: in laufenden Folgen alle schon erkannten,
 * noch ungeprüften Fakten nachprüfen, die jetzt über der Schwelle liegen. Gibt die Anzahl zurück.
 */
export function checkBacklog(threshold: number): number {
  let n = 0;
  for (const sid of runners.keys()) {
    const s = getSnapshot(sid);
    if (!s || s.session.status !== "running") continue;
    n += backlogFor(sid, s.session.throttle === "on" ? stricter(threshold) : threshold);
  }
  return n;
}

function backlogFor(sid: string, threshold: number): number {
  const s = getSnapshot(sid);
  if (!s) return 0;
  let n = 0;
  for (const c of s.claims) {
    if (c.verdict !== "unchecked" || c.checkworthiness < threshold) continue;
    if (c.type === "opinion" || c.type === "forecast") continue;
    if (busyClaim(c.id)) continue;
    queueCheck(sid, c.id, true, true);
    n++;
  }
  drain();
  return n;
}

// ---------------------------------------------------------------- Aktivitätsanzeige

export interface Activity {
  sessions: {
    id: string;
    title: string;
    source: string;
    /** Audio kommt gerade an (Live) */
    listening: boolean;
    /** Sekunden, seit die laufende Gliederung gestartet ist; null = gerade keine */
    analyzingFor: number | null;
    /** Gesprochenes, das noch auf die nächste Gliederung wartet (Sekunden Audio) */
    waitingAudio: number;
    pausedUntil: number | null;
    progress: string;
  }[];
  checks: { sid: string; claimId: string; text: string; sessionTitle: string; runningFor: number | null }[];
  research: { sid: string; title: string; runningFor: number }[];
}

export function getActivity(): Activity {
  const now = Date.now();
  const sessions: Activity["sessions"] = [];
  for (const r of runners.values()) {
    const s = getSnapshot(r.sessionId);
    if (!s) continue;
    const waiting = r.backlog.length ? r.backlog[r.backlog.length - 1].end - r.backlog[0].start : 0;
    sessions.push({
      id: s.session.id,
      title: s.session.title,
      source: s.session.source,
      listening: !!r.live && !r.live.closed && !!r.lastAudioAt && now - r.lastAudioAt < 5000,
      analyzingFor: r.analyzingSince ? Math.round((now - r.analyzingSince) / 1000) : null,
      waitingAudio: Math.round(waiting),
      pausedUntil: r.retryAt && r.retryAt > now ? r.retryAt : null,
      progress: s.session.progress,
    });
  }
  const text = (sid: string, id: string) => {
    const s = getSnapshot(sid);
    return { text: s?.claims.find((c) => c.id === id)?.text ?? "?", sessionTitle: s?.session.title ?? "?" };
  };
  const checks: Activity["checks"] = [
    ...[...checkJobs.entries()].map(([claimId, j]) => ({ sid: j.sid, claimId, ...text(j.sid, claimId), runningFor: Math.round((now - j.startedAt) / 1000) })),
    ...q.waiting.map((w) => ({ sid: w.sid, claimId: w.claimId, ...text(w.sid, w.claimId), runningFor: null })),
  ];
  return { sessions, checks, research: researchActivity() };
}

// ---------------------------------------------------------------- Rechercheauftrag

const researches: Map<string, { promise: Promise<void>; startedAt: number; controller: AbortController }> = ((g as { __research?: Map<string, { promise: Promise<void>; startedAt: number; controller: AbortController }> }).__research ??= new Map());

/** Recherchiert Kontext zur Folge (Webseite, Shownotes, Personen) – fließt in alle folgenden Gliederungen und Prüfungen ein. */
export function startResearch(sid: string, notes: string) {
  if (researches.has(sid)) return;
  const controller = new AbortController();
  meta(sid, { contextNotes: notes, contextStatus: "running" });
  const t0 = Date.now();
  const promise = (async () => {
    try {
      const s = getSnapshot(sid);
      if (!s) return;
      const { dossier, cost } = await researchContext(s, notes, controller.signal);
      addClaudeCost(sid, "Recherche", cost, { startedAt: t0 });
      if (controller.signal.aborted) return;
      meta(sid, { contextDossier: dossier, contextStatus: "done" });
    } catch (e) {
      addClaudeCost(sid, "Recherche", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e });
      if (controller.signal.aborted) return;
      console.error("[research]", sid, e);
      emit(sid, { type: "session_meta", patch: { contextStatus: "error" }, error: `Recherche fehlgeschlagen: ${friendlyError(e)}` });
    } finally {
      researches.delete(sid);
    }
  })();
  researches.set(sid, { promise, startedAt: Date.now(), controller });
}

export function researchActivity() {
  const now = Date.now();
  return [...researches.entries()].map(([sid, r]) => ({ sid, title: getSnapshot(sid)?.session.title ?? "?", runningFor: Math.round((now - r.startedAt) / 1000) }));
}

// ---------------------------------------------------------------- Statistiken für Nerds

/** Alles, was die Diagnose-Einblendung einer Folge anzeigt. Nur lesend. */
export function debugInfo(sid: string) {
  const now = Date.now();
  const s = getSnapshot(sid);
  if (!s) return null;
  const r = runners.get(sid);
  const st = statsOf(sid);
  const eff = effectiveCheck(s.session);
  const settings = getSettings();
  const backlogSec = r?.backlog.length ? r.backlog[r.backlog.length - 1].end - r.backlog[0].start : 0;
  const mem = process.memoryUsage();
  return {
    now,
    session: { id: s.session.id, status: s.session.status, source: s.session.source, mode: s.session.mode, analyzedUntil: s.session.analyzedUntil, throttle: s.session.throttle },
    runner: r
      ? {
          busy: r.busy,
          ended: r.ended,
          gate: Number.isFinite(r.gate) ? r.gate : null,
          backlogSegments: r.backlog.length,
          backlogSec: Math.round(backlogSec),
          window: s.session.mode !== "complete" && !s.topics.length ? FIRST_LISTENING_WINDOW : WINDOW[s.session.mode],
          analyzingForMs: r.analyzingSince ? now - r.analyzingSince : null,
          lastAnalysisAgoMs: r.lastAnalysis ? now - r.lastAnalysis : null,
          retryInMs: r.retryAt && r.retryAt > now ? r.retryAt - now : null,
          lastAudioAgoMs: r.lastAudioAt ? now - r.lastAudioAt : null,
          deepgram: r.live ? deepgramInfo(r.live, now) : null,
        }
      : null,
    audio: { chunks: st.audioChunks, bytes: st.audioBytes },
    ops: { total: st.ops, interims: st.interims, byType: st.opTypes },
    analyses: st.analyses.slice(-12),
    calls: st.calls.slice(-15),
    queue: {
      parallel: PARALLEL,
      running: q.running,
      waiting: q.waiting.length,
      mine: [...checkJobs.entries()].filter(([, j]) => j.sid === sid).map(([claimId, j]) => ({ claimId, ms: now - j.startedAt })),
      mineWaiting: q.waiting.filter((w) => w.sid === sid).length,
    },
    research: researches.has(sid) ? now - researches.get(sid)!.startedAt : null,
    settings: {
      useSubscription: settings.useSubscription,
      checkQuality: settings.checkQuality,
      threshold: settings.autoCheckThreshold,
      effectiveThreshold: eff.threshold,
      forceFast: eff.forceFast,
      claudeUsd: claudeCostOf(sid),
      throttleUsd: THROTTLE_CLAUDE_USD,
    },
    server: { uptimeMs: now - bootedAt, rssMb: Math.round(mem.rss / 1e6), heapMb: Math.round(mem.heapUsed / 1e6), sseClients: listenerCount(sid), node: process.version },
  };
}

/** Verbindungen, die vor einem Hot-Reload entstanden sind, haben die Zähler noch nicht. */
function deepgramInfo(live: DeepgramLive, now: number) {
  const st = live.stats ?? { msgs: 0, finals: 0, interims: 0, utteranceEnds: 0, lastMsgAt: 0, sentChunks: 0, keepAlives: 0 };
  return {
    open: live.isOpen ?? !live.closed,
    closed: live.closed,
    queued: live.queued ?? 0,
    pendingWords: live.pendingWords ?? 0,
    uptimeMs: now - live.startedAt,
    ...st,
    lastMsgAgoMs: st.lastMsgAt ? now - st.lastMsgAt : null,
  };
}

export type DebugInfo = NonNullable<ReturnType<typeof debugInfo>>;
