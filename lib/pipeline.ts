import { discoveryNotes } from "./context-discovery";
import { subscriptionActivity } from "./subscription-activity";
import { analyzeSpeakers, analyzeChunk, assessTopic, checkClaim, checkClaims, friendlyError, researchContext, reviewOutline, writeOverview, type Analysis, type Review, type Spend } from "./claude";
import { applyAndPublish, claudeCostOf, getSnapshot, listSessions, recordClaudeCall, recordUsage, savedTranscript, saveTranscript, saveStructure, type UsageRow } from "./db";
import { withCause, type CallRefs } from "./analytics";
import { listenerCount, publish, publishResync } from "./bus";
import { bootedAt, statsOf, traceAnalysis, traceCall } from "./debugstats";
import { DEEPGRAM_USD_PER_MIN, transcribeFile, transcribeUrl, type RawSegment } from "./deepgram";
import { liveRun, saveLiveBatch, type LiveBatch } from "./live-ingest";
import { downloadEpisode, episodeFile } from "./episodefile";
import { stricter } from "./checklevels";
import { checkValue } from "./check-rule";
import { covered, doubtful, drawSample, needsAssessment, needsControl, outlineChanges, outlineCheck, recordControl, selectClaims, topicShift, worthOf, type Selection } from "./decision-tasks";
import { partnersOf } from "./decide";
import { clearPause, pauseActive, stagePause } from "./pause";
import { PAUSED, pauseText } from "./subscription-limit";
import { claudeReady, getSettings } from "./settings";
import type { Stage } from "./model-router";
import { assessedMembers, assessmentOf, assessmentStale, centralClaim, conversationTopic, isOpenClaim, subjectKey, tickerAt, sameSubject, subjectOf, subjectTopicId, claimsOfTopic, newId, researchGroupKey, speakerRun, resolveSpeaker, restructure, type Restructure } from "./tree";
import type { Claim, ConversationSubject, Op, Segment, Session, Snapshot, TopicAssessment } from "./types";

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
  lastAnalysis: number;
  /** Live: nach einem Gliederungsfehler erst ab diesem Zeitpunkt erneut versuchen */
  retryAt?: number;
  /** Bereits gehörte Abschnitte nachträglich differenzierter erfassen, zwischen Live-Fenstern. */
  refinement?: Segment[];
  refinementRetryAt?: number;
  /** Kontrolldurchgang: nach einem Fehler erst ab diesem Zeitpunkt erneut */
  reviewRetryAt?: number;
  /** Letzte Gliederungsprüfung ausgelassen (Decisions): Beginn des ungeprüften Abschnitts */
  skippedFrom?: number;
  /** Für die Aktivitätsanzeige */
  analyzingSince?: number;
  /** Läuft gerade ein Kontrolldurchgang? (Für die Fortschrittsanzeige) */
  reviewingSince?: number;
  lastLiveAt?: number;
  timer?: ReturnType<typeof setInterval>;
}

const g = globalThis as unknown as { __runners?: Map<string, Runner>; __checkQ?: CheckQueue; __prevChecks?: Map<string, Extract<Op, { type: "set_check" }>>; __checkJobs?: Map<string, { sid: string; startedAt: number; controller: AbortController; group?: string }> };
const runners = (g.__runners ??= new Map<string, Runner>());
const failedRunners: Map<string, Runner> = ((g as typeof g & { __failedRunners?: Map<string, Runner> }).__failedRunners ??= new Map());

export function runnerOf(id: string) {
  return runners.get(id);
}

function emit(sid: string, op: Op) {
  applyAndPublish(sid, op);
  // Neue Fakten und neue Urteile ändern die Einordnung ihres Gesprächsthemas.
  if (op.type === "add_claim" || (op.type === "set_check" && op.verdict !== "pending")) scheduleAssessments(sid);
}

// ---------------------------------------------------------------- Pause am Abo-Limit

/** Bis wann die Aufgabe auf das Abo wartet; null = sie kann laufen. */
const pauseFor = (stage: Stage, s: Snapshot) => stagePause(stage, s.session.aiProfile);
/** Scheitert neben dem Abo auch das Ersatzmodell, kommt der nächste Versuch schon früher. */
const FALLBACK_RETRY = 5 * 60_000;

/** War der Fehler ein Abo-Limit? Dann der Zeitpunkt des nächsten Versuchs, sonst undefined. */
function limitRetryAt(e: unknown, stage: Stage, sid: string): number | undefined {
  const until = (e as { limitUntil?: number } | null)?.limitUntil;
  if (!until) return;
  const s = getSnapshot(sid);
  return s && pauseFor(stage, s) ? until : Math.min(until, Date.now() + FALLBACK_RETRY);
}

/** Einmalige Aufgaben, die nach der Pause nachgeholt werden (je Folge und Aufgabe höchstens eine). */
type Postponed = { timer: ReturnType<typeof setTimeout>; run: () => void };
const postponed: Map<string, Postponed> = ((g as { __postponed?: Map<string, Postponed> }).__postponed ??= new Map());
function postpone(sid: string, stage: Stage, at: number, run: () => void) {
  const key = `${sid}|${stage}`;
  clearTimeout(postponed.get(key)?.timer);
  const now = () => {
    postponed.delete(key);
    if (getSnapshot(sid)) run();
  };
  const timer = setTimeout(now, Math.min(Math.max(0, at - Date.now()) + 5_000, 2 ** 31 - 1));
  timer.unref?.();
  postponed.set(key, { timer, run: now });
}

/** „Erneut versuchen“ während der Pause: Alles Wartende sofort wieder aufnehmen, in allen Folgen. */
export function liftPause() {
  clearPause();
  for (const job of q.waiting) job.notBefore = undefined;
  for (const r of runners.values()) r.retryAt = r.reviewRetryAt = r.refinementRetryAt = undefined;
  for (const { timer, run } of [...postponed.values()]) {
    clearTimeout(timer);
    run();
  }
  for (const [sid, st] of assessing) if (st.timer) {
    clearTimeout(st.timer);
    st.timer = undefined;
    scheduleAssessments(sid);
  }
  drain();
}

function pausedProgress(resumeAt: number) {
  return `${pauseText(resumeAt - 60_000)} Das Transkript läuft weiter, der Rest wird nachgeholt.`;
}

/** Zeigt die Pause als Fortschritt an, ohne bei jedem Takt erneut zu schreiben. */
function showPause(sid: string, resumeAt: number) {
  const progress = pausedProgress(resumeAt);
  if (getSnapshot(sid)?.session.progress !== progress) meta(sid, { progress });
}

/**
 * Einmal nach dem Serverstart: Folgen, die in einer Pause unterbrochen wurden, von selbst fortsetzen.
 * Aufgerufen beim ersten Öffnen der App.
 */
export function resumePaused() {
  const state = g as { __pausedResumed?: boolean };
  if (state.__pausedResumed) return;
  state.__pausedResumed = true;
  for (const { session, verdicts } of listSessions()) {
    if (session.source === "demo" || runners.has(session.id)) continue;
    if (session.progress.startsWith(PAUSED) || verdicts.includes("pending")) recoverStale(session.id);
  }
}

function bumpCost(sid: string, usd: number) {
  if (!usd) return;
  const s = getSnapshot(sid);
  if (s) emit(sid, { type: "session_meta", patch: { costUsd: s.session.costUsd + usd } });
}

/** Claude-Verbrauch (Tokens + Websuchen) erfassen und der Folge anrechnen. Gibt die ID im Aufrufprotokoll zurück. */
function addClaudeCost(sid: string, purpose: Exclude<UsageRow["purpose"], "Transkription">, spends: Spend[] = [], trace?: { startedAt?: number; error?: unknown; refs?: CallRefs }): string | undefined {
  const abo = spends.some((x) => x.via === "Abo" || x.model.endsWith("(Abo)"));
  const api = spends.some((x) => x.via !== "Lokal" && x.via !== "Abo" && !x.model.endsWith("(Abo)"));
  traceCall(sid, {
    at: Date.now(),
    purpose,
    models: [...new Set(spends.map((x) => x.model))],
    via: abo && api ? "API+Abo" : abo ? "Abo" : api ? "API" : spends.some(x => x.via === "Lokal") ? "Lokal" : "–",
    ms: trace?.startedAt ? Date.now() - trace.startedAt : null,
    tokens: spends.reduce((n, x) => n + x.tokens, 0),
    usd: spends.reduce((n, x) => n + x.tokensUsd + x.searchUsd, 0),
    searches: spends.reduce((n, x) => n + x.searches, 0),
    error: trace?.error === undefined ? undefined : trace.error instanceof Error ? trace.error.message : String(trace.error),
  });
  // Aufrufprotokoll (lib/analytics.ts): getrennte Tokenarten, Listenpreis, Weg, Dauer, Bezug
  const callId = recordClaudeCall(sid, purpose, spends, trace);
  bumpCost(sid, spends.reduce((n, x) => n + x.tokensUsd + x.searchUsd, 0));
  maybeThrottle(sid);
  return callId;
}

/** Bezug eines Aufrufs auf einen Gesprächsausschnitt (für Kosten je Gesprächsstunde). */
function spanOf(segs: { start: number; end: number }[]): CallRefs {
  return segs.length ? { spanFrom: segs[0].start, spanTo: segs[segs.length - 1].end } : {};
}

function checkRefs(s: Snapshot, ids: string[]): CallRefs {
  const c = s.claims.find((x) => x.id === ids[0]);
  return { claimIds: ids, topicId: c?.aspectId, researchGroup: c?.researchGroup };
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

function maybeThrottle(sid: string) {
  const s = getSnapshot(sid);
  if (!s || s.session.source === "demo" || s.session.throttle !== "") return;
  if (claudeCostOf(sid) < THROTTLE_CLAUDE_USD) return;
  emit(sid, { type: "session_meta", patch: { throttle: "on" } });
  // Wartende automatische Checks, die jetzt unter der Schwelle liegen, zurück auf „ungeprüft“
  const { threshold } = effectiveCheck({ throttle: "on" });
  const worth = worthOf();
  const keep: typeof q.waiting = [];
  for (const job of q.waiting) {
    const c = job.sid === sid && job.auto ? s.claims.find((x) => x.id === job.claimId) : undefined;
    if (c && worth(c) < threshold && !prevChecks.has(c.id)) {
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

function addFileTranscriptionCost(sid: string, minutes: number) {
  const usd = minutes * DEEPGRAM_USD_PER_MIN.prerecorded;
  recordUsage(sid, [{ purpose: "Transkription", service: "Deepgram", model: "Nova-3 Datei", quantity: minutes, unit: "Minuten", usd }]);
  bumpCost(sid, usd);
}

function meta(sid: string, patch: Partial<Pick<Session, "status" | "progress" | "analyzedUntil" | "reviewedUntil" | "profile" | "focus" | "overview" | "title" | "summary" | "contextNotes" | "contextDossier" | "contextStatus" | "audioFile" | "audioOffset">>) {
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
  return raw.filter((r) => r.text.trim()).map((r) => ({ id: newId("seg"), speakerId: speakerFor(sid, r.speaker, run), start: r.start, end: r.end, text: r.text.trim(), ...(r.words?.length ? { words: r.words } : {}) }));
}

// ---------------------------------------------------------------- Analyse-Fenster

/** Wie viel Transkript (Sekunden) Claude auf einmal bekommt. */
// Sekunden Gespräch pro Gliederungsschritt. Beim Hören früh beginnen und regelmäßig nachziehen.
const WINDOW = { complete: 240, follow: 60, live: 25 };
const FIRST_LISTENING_WINDOW = 12;
/** Nach so viel neu gegliedertem Gespräch (Sekunden) kontrolliert ein stärkeres Modell die Gliederung. */
export const REVIEW_EVERY = 480;
/** Höchstens so viel Transkript pro Kontrolldurchgang. */
const REVIEW_SPAN = 600;
/** Am Ende der Folge lohnt sich die Kontrolle auch für einen kürzeren Rest. */
const REVIEW_REST = 60;
/** So früh entsteht das Gesprächsprofil, nach dem Zuschnitt und Gewichtung sich richten. */
const PROFILE_AFTER = 120;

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
      const pause = pauseFor("Gliederung", s);
      if (pause && (r.backlog.some(x => x.end <= r.gate) || r.ended)) {
        r.retryAt = pause.resumeAt;
        showPause(r.sessionId, pause.resumeAt);
        break;
      }
      if (!pause && s.session.progress.startsWith(PAUSED)) meta(r.sessionId, { progress: s.session.mode === "live" && !r.ended ? "Höre zu …" : "" });
      if (!s.session.profile && !r.refinement?.length && reviewDue(r, PROFILE_AFTER) && await review(r, PROFILE_AFTER)) continue;
      const ready = r.backlog.filter((x) => x.end <= r.gate);
      const span = ready.length ? ready[ready.length - 1].end - ready[0].start : 0;
      const listening = s.session.mode !== "complete";
      const win = listening && !s.topics.length ? FIRST_LISTENING_WINDOW : WINDOW[s.session.mode];
      // Warten, bis ein Fenster voll ist – außer alles ist da oder es ist länger nichts passiert.
      const allIn = r.ended && ready.length === r.backlog.length;
      const stale = Date.now() - r.lastAnalysis > (s.session.mode === "live" ? 25_000 : 60_000);
      if (!ready.length || (span < win && !allIn && !stale)) {
        if (!r.refinement?.length) {
          // Zwischen zwei Live-Fenstern: die bisherige Gliederung kontrollieren.
          const every = s.session.throttle === "on" ? REVIEW_SPAN : REVIEW_EVERY;
          if (reviewDue(r, every) && await review(r, every)) continue;
          break;
        }
        if ((r.refinementRetryAt ?? 0) > Date.now()) break;
        const take: Segment[] = [];
        for (const seg of r.refinement) {
          if (take.length && seg.end - take[0].start > 120) break;
          take.push(seg);
        }
        r.analyzingSince = Date.now();
        try {
          await runAnalysis(r.sessionId, take, false, r.controller.signal, true);
          r.refinement = r.refinement.slice(take.length);
          r.refinementRetryAt = undefined;
        } catch (e) {
          if (r.controller.signal.aborted) throw e;
          const limited = limitRetryAt(e, "Gliederung", r.sessionId);
          r.refinementRetryAt = limited ?? Date.now() + 60_000;
          if (limited) showPause(r.sessionId, limited);
          else meta(r.sessionId, { progress: `Ergänzung pausiert – ${friendlyError(e)} Neuer Versuch in einer Minute; das Mithören läuft weiter.` });
          break;
        } finally {
          r.analyzingSince = undefined;
        }
        continue;
      }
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
        // Am Abo-Limit in jedem Modus warten statt abzubrechen.
        const limited = limitRetryAt(e, "Gliederung", r.sessionId);
        if (limited) {
          r.retryAt = limited;
          showPause(r.sessionId, limited);
          break;
        }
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
    if (r.ended && !r.backlog.length && !r.refinement?.length && !((r.retryAt ?? 0) > Date.now())) {
      // Vor dem Abschluss noch den unkontrollierten Rest durchgehen.
      if (r.skippedFrom !== undefined) {
        meta(r.sessionId, { reviewedUntil: r.skippedFrom });
        r.skippedFrom = undefined;
      }
      while (reviewDue(r, REVIEW_REST) && await review(r, REVIEW_REST));
      // Gliederungsprüfung, Abschluss und Übersicht nicht auslassen, sondern nach dem Abo-Limit nachholen.
      const s = getSnapshot(r.sessionId);
      const pause = s && (pauseFor("Gliederung", s) ?? pauseFor("Kontrollgang", s) ?? (s.session.overview ? pauseFor("Übersicht", s) : null));
      if (pause) {
        r.retryAt = pause.resumeAt;
        showPause(r.sessionId, pause.resumeAt);
        return;
      }
      // Während der Kontrolle kann die Aufnahme weitergegangen sein.
      if (r.ended && !r.backlog.length) await finish(r);
    }
  } catch (e) {
    if (!r.controller.signal.aborted) fail(r.sessionId, e);
  } finally {
    r.busy = false;
  }
}

/** Kontrolliert den nächsten Abschnitt, sobald genug Neues da ist. Gibt zurück, ob etwas geprüft wurde. */
/** Das nächste unkontrollierte Stück, sobald genug Neues da ist. Bewusst synchron: sonst wartet der Live-Ablauf. */
function reviewDue(r: Runner, due: number): Segment[] | null {
  if ((r.reviewRetryAt ?? 0) > Date.now()) return null;
  const s = getSnapshot(r.sessionId);
  if (!s?.topics.length || pauseFor("Kontrollgang", s)) return null;
  const from = s.session.reviewedUntil ?? 0;
  const until = s.session.analyzedUntil ?? 0;
  if (until - from < due) return null;
  const segs: Segment[] = [];
  for (const seg of s.segments) {
    if (seg.end <= from || seg.end > until) continue;
    if (segs.length && seg.end - segs[0].start > REVIEW_SPAN) break;
    segs.push(seg);
  }
  return segs.length ? segs : null;
}

async function review(r: Runner, due: number): Promise<boolean> {
  return !!reviewDue(r, due) && withOutline(r.sessionId, () => reviewNow(r, due));
}

async function reviewNow(r: Runner, due: number): Promise<boolean> {
  const sid = r.sessionId;
  const signal = r.controller.signal;
  const segs = reviewDue(r, due);
  const s = getSnapshot(sid);
  if (!segs || !s) return false;
  const t0 = Date.now();
  r.analyzingSince = t0;
  r.reviewingSince = t0;
  try {
    // Nie zwei Prüfungen nacheinander auslassen und nie die letzte vor dem Abschluss.
    const check = await outlineCheck(sid, s, segs, due > REVIEW_REST && r.skippedFrom === undefined);
    signal.throwIfAborted();
    if (check?.skip) {
      r.skippedFrom = s.session.reviewedUntil ?? 0;
      meta(sid, { reviewedUntil: segs[segs.length - 1].end });
      refreshOverview(sid, false);
      return true;
    }
    const { review: found, cost } = await reviewOutline(s, segs, signal);
    const callId = addClaudeCost(sid, "Kontrollgang", cost, { startedAt: t0, refs: spanOf(segs) });
    signal.throwIfAborted();
    const selection = await selectClaims(sid, getSnapshot(sid) ?? s, found.claims, effectiveCheck(s.session).threshold);
    signal.throwIfAborted();
    check?.settle(outlineChanges(getSnapshot(sid) ?? s, found));
    withCause({ stage: "Kontrollgang", callId }, () => applyReview(sid, found, segs, {}, selection));
    r.skippedFrom = undefined;
    sampleLater(sid, selection);
    meta(sid, { reviewedUntil: segs[segs.length - 1].end });
    r.reviewRetryAt = undefined;
    refreshOverview(sid, false);
    return true;
  } catch (e) {
    if (signal.aborted) throw e;
    // Die Kontrolle ist eine Zugabe: Sie darf weder das Mithören noch den Abschluss aufhalten.
    addClaudeCost(sid, "Kontrollgang", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e, refs: spanOf(segs) });
    console.error("[pipeline] Kontrolle der Gliederung fehlgeschlagen", e);
    r.reviewRetryAt = limitRetryAt(e, "Kontrollgang", sid) ?? Date.now() + 120_000;
    return false;
  } finally {
    r.analyzingSince = undefined;
    r.reviewingSince = undefined;
  }
}

function applyReview(sid: string, found: Review, segs: Segment[], keep: OutlineScope = {}, selection?: Selection<Analysis["claims"][number]>) {
  const before = getSnapshot(sid)!;
  // Neues läuft denselben Weg wie in der Live-Gliederung (samt automatischer Prüfung).
  const aspectRefs = applyAnalysis(sid, {
    new_topics: found.new_topics, new_aspects: found.new_aspects, claims: found.claims, renames: found.renames,
    summaries: found.summaries, move_aspects: found.move_aspects, merge_topics: found.merge_topics,
    claim_updates: [], conversation_contexts: [], segment_kinds: [], speaker_names: [], speaker_matches: [],
    episode_summary: null, episode_title: null,
  }, segs, true, selection);
  const aspect = (x: string) => aspectRefs.get(x) ?? x;
  commitStructure(sid, {
    moves: found.move_claims.map((m) => ({ claimId: m.claim, aspectId: aspect(m.aspect), researchGroup: m.research_group })),
    merges: found.merge_claims,
    contexts: found.group_contexts.map((c) => ({ aspectId: aspect(c.aspect), researchGroup: c.research_group, text: c.context })),
    weights: found.weights.map((w) => ({ claimId: w.claim, aside: w.aside })),
    // Der Bereich, den der Nutzer gerade ansieht, verschwindet auch dann nicht, wenn er leer wird.
  }, { ...before, claims: before.claims.filter((c) => c.aspectId !== keep.aspectId), aspects: before.aspects.filter((a) => a.topicId !== keep.topicId) });
  if (found.profile?.trim()) meta(sid, { profile: found.profile.trim().slice(0, 600) });
}

/** Umbau speichern und die Prüfaufträge an die neue Gewichtung anpassen. */
function commitStructure(sid: string, plan: Restructure, before?: Snapshot) {
  const current = getSnapshot(sid)!;
  const next = restructure(current, plan, before);
  const was = new Map(current.claims.map((c) => [c.id, !!c.aside]));
  const kept = new Map(next.claims.map((c) => [c.id, c]));
  const dropped = q.waiting.filter((job) => job.sid === sid && (!kept.has(job.claimId) || (job.auto && kept.get(job.claimId)!.aside)));
  q.waiting = q.waiting.filter((job) => !dropped.includes(job));
  saveStructure(sid, next, plan.merges);
  scheduleAssessments(sid);
  for (const job of dropped) {
    const c = kept.get(job.claimId);
    if (c?.verdict !== "pending") continue;
    const prev = prevChecks.get(c.id);
    prevChecks.delete(c.id);
    emit(sid, prev ?? { type: "set_check", claimId: c.id, verdict: "unchecked", confidence: null, reasoning: "", finding: "", sources: [], checkedAt: null });
  }
  // Was jetzt als wesentlich gilt, wird nachgeprüft.
  const { threshold } = effectiveCheck(current.session);
  const worth = worthOf();
  for (const c of next.claims) {
    if (!was.get(c.id) || c.aside || !isOpenClaim(c) || worth(c) < threshold) continue;
    queueCheck(sid, c.id, { auto: true });
    const job = q.waiting.find((x) => x.sid === sid && x.claimId === c.id);
    if (job) job.until = undefined;
  }
  drain();
}

export interface OutlineScope {
  topicId?: string;
  aspectId?: string;
}

/** Je Aufruf höchstens so viel Transkript, damit die genauere Gliederung vollständig ins Antwortlimit passt. */
const DETAIL_SPAN = 480;
const detailing: Map<string, { scope: string; startedAt: number }> = ((g as { __detailing?: Map<string, { scope: string; startedAt: number }> }).__detailing ??= new Map());

/** Auftrag des Nutzers: einen Bereich (oder die ganze Folge) genauer gliedern. */
export async function detailOutline(sid: string, scope: OutlineScope, wish: string, through = Infinity, mode: "finer" | "tidy" | "review" = "finer") {
  const s = getSnapshot(sid);
  if (!s) throw new Error("Folge nicht gefunden.");
  const topic = scope.topicId ? s.topics.find((t) => t.id === scope.topicId) : undefined;
  const aspect = scope.aspectId ? s.aspects.find((a) => a.id === scope.aspectId) : undefined;
  if ((scope.topicId && !topic) || (scope.aspectId && !aspect)) throw new Error("Diesen Bereich gibt es nicht mehr.");
  if (mode === "review" && (topic || aspect)) throw new Error("Die Gliederungsprüfung läuft immer über die ganze Folge.");
  const label = aspect ? `Unterthema „${aspect.title}“ [${aspect.id}]` : topic ? `Themenbereich „${topic.title}“ [${topic.id}]` : "die ganze Folge";
  const claims = aspect ? s.claims.filter((c) => c.aspectId === aspect.id) : topic ? claimsOfTopic(s, topic.id) : s.claims;
  const heard = s.segments.filter((seg) => seg.end <= Math.min(through, s.session.analyzedUntil) && seg.kind !== "advertisement");
  // Für einen Bereich genügt das Gespräch rund um seine Aussagen.
  const segs = aspect || topic ? heard.filter((seg) => claims.some((c) => c.start >= seg.start - 90 && c.start <= seg.end + 90)) : heard;
  if (!segs.length || !claims.length) throw new Error("Dazu gibt es noch kein gegliedertes Gespräch.");
  if (detailing.has(sid)) throw new Error("Eine genauere Gliederung läuft bereits.");
  detailing.set(sid, { scope: `${mode === "tidy" ? "Zusammenführen: " : mode === "review" ? "Gliederungsprüfung: " : ""}${label.replace(/ \[[^\]]*\]$/, "")}`, startedAt: Date.now() });

  // Zusammenführen braucht kein Transkript, nur die ganze Gliederung auf einmal.
  const chunks: Segment[][] = mode === "tidy" ? [[]] : [];
  // Kontrollgang: der noch nicht kontrollierte Teil; ist alles kontrolliert, das ganze Gespräch noch einmal.
  const reviewed = s.session.reviewedUntil ?? 0;
  const open = segs.filter((seg) => seg.end > reviewed);
  const pending = mode === "review" && open.length && open.at(-1)!.end - open[0].start >= 30 ? open : segs;
  const span = mode === "review" ? REVIEW_SPAN : DETAIL_SPAN;
  if (mode !== "tidy") for (const seg of mode === "review" ? pending : segs) {
    const chunk = chunks.at(-1);
    if (chunk && seg.end - chunk[0].start <= span) chunk.push(seg);
    else chunks.push([seg]);
  }
  const signal = runners.get(sid)?.controller.signal ?? new AbortController().signal;
  const added = { topics: 0, aspects: 0, claims: 0, moved: 0, merged: 0 };
  try {
    for (const chunk of chunks) {
      await withOutline(sid, async () => {
        signal.throwIfAborted();
        const current = getSnapshot(sid);
        if (!current) return;
        const t0 = Date.now();
        let result: Awaited<ReturnType<typeof reviewOutline>>;
        try {
          result = mode === "review" ? await reviewOutline(current, chunk, signal) : await reviewOutline(current, chunk, signal, false, { scope: label, wish, mode });
        } catch (e) {
          addClaudeCost(sid, "Kontrollgang", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e, refs: { ...spanOf(chunk), topicId: scope.aspectId ?? scope.topicId, detail: mode } });
          throw e;
        }
        if (!getSnapshot(sid)) return;
        const callId = addClaudeCost(sid, "Kontrollgang", result.cost, { startedAt: t0, refs: { ...spanOf(chunk), topicId: scope.aspectId ?? scope.topicId, detail: mode } });
        const before = getSnapshot(sid)!;
        const topics = new Set(before.topics.map((x) => x.id));
        const aspects = new Set(before.aspects.map((x) => x.id));
        const places = new Map(before.claims.map((c) => [c.id, c.aspectId]));
        withCause({ stage: "Kontrollgang", callId, detail: mode }, () => applyReview(sid, result.review, chunk, scope));
        if (mode === "review" && chunk.length) meta(sid, { reviewedUntil: Math.max(getSnapshot(sid)!.session.reviewedUntil ?? 0, chunk[chunk.length - 1].end) });
        const after = getSnapshot(sid)!;
        added.topics += after.topics.filter((x) => !topics.has(x.id)).length;
        added.aspects += after.aspects.filter((x) => !aspects.has(x.id)).length;
        added.claims += after.claims.filter((c) => !places.has(c.id)).length;
        added.moved += after.claims.filter((c) => places.has(c.id) && places.get(c.id) !== c.aspectId).length;
        const groups = (x: typeof before) => new Set(x.claims.filter((c) => c.researchGroup).map((c) => `${c.aspectId}|${c.researchGroup}`)).size;
        added.merged += Math.max(0, before.topics.length - after.topics.length) + Math.max(0, groups(before) - groups(after));
      });
    }
    if (mode === "review") refreshOverview(sid, false);
    return added;
  } finally {
    detailing.delete(sid);
  }
}

/** Nach geändertem Fokus: Profil und Gewichtung aller Fakten neu bestimmen, ohne die Gliederung umzubauen. */
export function reweighSession(sid: string) {
  return withOutline(sid, () => reweigh(sid));
}

async function reweigh(sid: string) {
  const s = getSnapshot(sid);
  if (!s || s.session.source === "demo" || !s.claims.length) return;
  const t0 = Date.now();
  try {
    // Am Anfang stellt sich ein Podcast meist selbst vor: daran lässt sich die Form erkennen.
    const opening = s.segments.filter((seg) => seg.end - s.segments[0].start <= 180);
    const { review: found, cost } = await reviewOutline(s, opening, undefined, true);
    if (!getSnapshot(sid)) return;
    const callId = addClaudeCost(sid, "Gewichtung", cost, { startedAt: t0 });
    withCause({ stage: "Gewichtung", callId }, () => commitStructure(sid, { moves: [], merges: [], contexts: [], weights: found.weights.map((w) => ({ claimId: w.claim, aside: w.aside })) }));
    if (found.profile?.trim()) meta(sid, { profile: found.profile.trim().slice(0, 600) });
  } catch (e) {
    if (getSnapshot(sid)) addClaudeCost(sid, "Gewichtung", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e });
    const limited = limitRetryAt(e, "Gewichtung", sid);
    if (limited) return postpone(sid, "Gewichtung", limited, () => void reweighSession(sid));
    console.error("[pipeline] Gewichtung fehlgeschlagen", e);
  }
}

function fmtMin(sec: number) {
  return `${Math.floor(sec / 60)} min`;
}

/** Nur ein Umbau der Gliederung zugleich: Live-Fenster, Kontrolle und Aufträge des Nutzers laufen nacheinander. */
const outlineLocks = new Map<string, Promise<void>>();
function withOutline<T>(sid: string, fn: () => Promise<T>): Promise<T> {
  const previous = outlineLocks.get(sid);
  const run = previous ? previous.then(fn) : fn();
  const tail: Promise<void> = run.then(() => {}, () => {}).then(() => { if (outlineLocks.get(sid) === tail) outlineLocks.delete(sid); });
  outlineLocks.set(sid, tail);
  return run;
}

function runAnalysis(sid: string, segs: Segment[], final: boolean, signal: AbortSignal, refine = false) {
  return withOutline(sid, () => analyze(sid, segs, final, signal, refine));
}

async function analyze(sid: string, segs: Segment[], final: boolean, signal: AbortSignal, refine: boolean) {
  signal.throwIfAborted();
  const beforeResearch = getSnapshot(sid);
  // Ein gespeicherter Lauf ohne Prozess wurde durch einen Server-Neustart unterbrochen.
  if (beforeResearch?.session.contextStatus === "running" && !researches.has(sid)) {
    resumeResearch(sid, beforeResearch);
  }
  // Nur ausdrücklich beauftragte Recherche abwarten. Die automatische Suche läuft parallel.
  const pending = researches.get(sid);
  if (pending && !pending.automatic) {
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
  const shift = final || refine ? undefined : await topicShift(sid, s, before, segs);
  signal.throwIfAborted();
  let res: { analysis: Analysis; cost: Spend[] };
  const t0 = Date.now();
  const audioSec = segs.length ? segs[segs.length - 1].end - segs[0].start : 0;
  try {
    res = await analyzeChunk(s, segs, before, final, signal, refine, shift?.hint);
  } catch (e) {
    addClaudeCost(sid, "Gliederung", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e, refs: { ...spanOf(segs), detail: refine ? "refine" : final ? "final" : undefined } });
    traceAnalysis(sid, { at: Date.now(), ms: Date.now() - t0, segments: segs.length, audioSec, error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
  addClaudeCost(sid, "Gliederung", res.cost, { startedAt: t0, refs: { ...spanOf(segs), detail: refine ? "refine" : final ? "final" : undefined } });
  traceAnalysis(sid, { at: Date.now(), ms: Date.now() - t0, segments: segs.length, audioSec });
  signal.throwIfAborted();
  // Historische Ergänzungen dürfen Live-Kontext, Zusammenfassungen und Stimmen nicht zurücksetzen.
  const analysis = refine ? { ...res.analysis, episode_summary: null, episode_title: null,
    summaries: res.analysis.summaries.filter(item => !s.topics.some(t => t.id === item.id) && !s.aspects.some(a => a.id === item.id)),
    renames: [], merge_topics: [], move_aspects: [], speaker_names: [], speaker_matches: [], segment_kinds: [],
    conversation_contexts: res.analysis.conversation_contexts.map(item => ({ ...item, current: false })) } : res.analysis;
  const selection = await selectClaims(sid, getSnapshot(sid) ?? s, analysis.claims, effectiveCheck(s.session).threshold);
  signal.throwIfAborted();
  applyAnalysis(sid, analysis, segs, refine, selection);
  shift?.settle(getSnapshot(sid)!);
  sampleLater(sid, selection);
  if (!refine) {
    const notes = discoveryNotes(getSnapshot(sid)!, final);
    if (notes && claudeReady(undefined, "Recherche", s.session.aiProfile)) startResearch(sid, notes, true);
  }
}

/** Stichprobe der Prüfauswahl: gelegentlich eine Aussage prüfen, die keine der Auswahlen genommen hätte. */
function sampleLater(sid: string, selection?: Selection<Analysis["claims"][number]>) {
  if (!selection) return;
  const ids = new Set(selection.ids.values());
  void selection.done.then(scores => {
    const s = getSnapshot(sid);
    if (!s || s.session.status !== "running" || s.session.throttle === "on") return;
    const { threshold } = effectiveCheck(s.session);
    if (threshold > 1) return;
    const id = drawSample(sid, s.claims.filter(c => ids.has(c.id) && isOpenClaim(c) && !c.aside && !busyClaim(c.id) &&
      checkValue(c) < threshold && (scores.get(c.id) ?? 0) < threshold));
    if (!id) return;
    queueCheck(sid, id, { auto: true });
    drain();
  }).catch(e => console.warn("[decisions] Stichprobe übersprungen", e));
}

/** Bereits analysiertes Transkript ergänzen; vorhandene Checks und die Aufnahme bleiben erhalten. */
export function refineSession(sid: string) {
  const s = getSnapshot(sid);
  if (!s || s.session.source === "demo") throw new Error("Folge nicht gefunden.");
  const segments = s.segments.filter(seg => seg.end <= s.session.analyzedUntil).sort((a, b) => a.start - b.start);
  if (!segments.length) return 0;
  const existing = runners.get(sid);
  const r = existing ?? makeRunner(sid);
  if (!existing) {
    r.ended = true;
    r.shown = new Set(s.segments.map(seg => seg.id));
    meta(sid, { status: "running", progress: "Ergänze die einzelnen recherchierten Aussagen …" });
  }
  if (r.refinement?.length) return r.refinement.length;
  r.refinement = segments;
  r.refinementRetryAt = undefined;
  const queued = r.refinement.length;
  // Auch ein vor Hot-Reload gestarteter Runner soll die aktuelle Gliederungslogik verwenden.
  clearInterval(r.timer);
  r.timer = setInterval(() => void pump(r), 2_000);
  void pump(r);
  return queued;
}

/** Übersetzt Claudes Antwort in Baum-Operationen. Unbekannte IDs werden still ignoriert. */
function applyAnalysis(sid: string, an: Analysis, segs: Segment[], refine = false, selection?: Selection<Analysis["claims"][number]>): Map<string, string> {
  const s = getSnapshot(sid)!;
  const topicIds = new Set(s.topics.map((t) => t.id));
  const aspectIds = new Set(s.aspects.map((a) => a.id));
  const topicRefs = new Map<string, string>();
  const aspectRefs = new Map<string, string>();
  const claimRefs = new Map<string, string | null>();
  const resolveTopic = (x: string) => (topicIds.has(x) ? x : topicRefs.get(x));
  const resolveAspect = (x: string) => (aspectIds.has(x) ? x : aspectRefs.get(x));

  let tPos = s.topics.length ? Math.max(...s.topics.map((t) => t.position)) + 1 : 0;
  for (const t of an.new_topics) {
    const id = newId("t");
    topicRefs.set(t.ref, id);
    topicIds.add(id);
    emit(sid, { type: "add_topic", topic: { id, title: t.title, summary: t.summary, position: tPos++ } });
  }
  const aCount = new Map<string, number>();
  for (const a of s.aspects) aCount.set(a.topicId, (aCount.get(a.topicId) ?? 0) + 1);
  for (const a of an.new_aspects) {
    const topicId = resolveTopic(a.topic);
    if (!topicId) continue;
    const id = newId("a");
    aspectRefs.set(a.ref, id);
    aspectIds.add(id);
    const pos = aCount.get(topicId) ?? 0;
    aCount.set(topicId, pos + 1);
    emit(sid, { type: "add_aspect", aspect: { id, topicId, title: a.title, summary: a.summary, position: pos } });
  }

  const threshold = effectiveCheck(s.session).threshold;
  const worth = worthOf();
  // Bei erneut verarbeiteten Fenstern dieselbe Aussage am selben Absatz nur einmal prüfen.
  const claimKey = (segmentId: string, text: string) => JSON.stringify([segmentId, text.trim().replace(/\s+/g, " ")]);
  const existing = new Map(s.claims.filter(c => c.segmentId).map(c => [claimKey(c.segmentId!, c.text), c.id]));
  let cPos = s.claims.length;
  const toCheck: string[] = [];
  const shadow = getSettings().shadow;
  for (const c of an.claims) {
    const aspectId = resolveAspect(c.aspect);
    if (!aspectId) continue;
    const segmentId = c.segment_id;
    const related = s.segments.filter((x) => x.id === segmentId || x.id.startsWith(`${segmentId}~`));
    const quote = c.quote?.trim();
    const matching = quote ? related.filter((x) => x.text.includes(quote)) : [];
    const seg = matching.length === 1 ? matching[0] : related[0] ?? segs.find((x) => x.id === segmentId);
    if (!seg || !c.text.trim()) continue;
    const key = claimKey(seg.id, c.text);
    const duplicate = existing.get(key);
    if (duplicate) {
      if (c.ref) claimRefs.set(c.ref, claimRefs.has(c.ref) ? null : duplicate);
      continue;
    }
    const checkable = c.type !== "opinion" && c.type !== "forecast";
    const id = selection?.ids.get(c) ?? newId("c");
    const checkScore = selection?.scores.get(id);
    const auto = checkable && !c.aside && worth({ type: c.type, text: c.text.trim(), checkworthiness: c.checkworthiness, checkScore }) >= threshold;
    const claim: Claim = {
      id,
      aspectId,
      researchGroup: c.research_group?.trim().slice(0, 120) || undefined,
      text: c.text,
      quote: c.quote,
      speakerId: seg.speakerId,
      sourceSpeakerId: seg.sourceSpeakerId ?? seg.speakerId,
      manualSpeakerId: seg.manualSpeakerId,
      start: seg.start,
      segmentId: seg.id,
      type: c.type,
      checkworthiness: Math.max(0, Math.min(1, c.checkworthiness)),
      checkScore,
      aside: c.aside || undefined,
      verdict: auto ? "pending" : checkable ? "unchecked" : "not_checkable",
      confidence: null,
      reasoning: "",
      finding: "",
      sources: [],
      checkedAt: null,
      position: cPos++,
    };
    existing.set(key, claim.id);
    emit(sid, { type: "add_claim", claim });
    if (c.ref) claimRefs.set(c.ref, claimRefs.has(c.ref) ? null : claim.id);
    if (shadow) void import("./compare-server").then(m => m.sample(sid, claim, s.claims)).catch(() => {});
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
    if (checkable && (wasChecked || (!c.aside && worth({ type: c.type, text: u.text.trim(), checkworthiness }) >= threshold))) recheck.push(c.id);
  }

  for (const r of an.renames) {
    if (topicIds.has(r.id)) emit(sid, { type: "rename", kind: "topic", id: r.id, title: r.title });
    else if (aspectIds.has(r.id)) emit(sid, { type: "rename", kind: "aspect", id: r.id, title: r.title });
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
  applySpeakerAnalysis(sid, an);
  const fresh = getSnapshot(sid)!;
  // A window-wide description is safe to show once its last segment has been heard.
  const lastSegment = segs.at(-1);
  let hasCurrent = false;
  for (const item of an.conversation_contexts ?? []) {
    if (!lastSegment) break;
    const group = item.research_group?.trim().slice(0, 120) || null;
    const ownerId = group ? resolveAspect(item.owner) : resolveTopic(item.owner);
    if (!ownerId) continue;
    if (refine && fresh.contexts?.some(c => c.ownerId === ownerId && c.researchGroup === group && c.at === lastSegment.end)) continue;
    const subject = { ownerId, researchGroup: group };
    const topicId = subjectTopicId(fresh, subject);
    if (!fresh.topics.some(t => t.id === topicId)) continue;
    if (group && !fresh.claims.some(c => c.aspectId === ownerId && c.researchGroup === group)) continue;
    const ref = item.central_claim;
    const id = ref && (claimRefs.has(ref) ? claimRefs.get(ref) : ref);
    const central = centralClaim(fresh, subject, id);
    const current = item.current && !hasCurrent;
    if (current) {
      hasCurrent = true;
      if (topicId !== fresh.session.currentTopicId) emit(sid, { type: "session_meta", patch: { currentTopicId: topicId } });
    }
    emit(sid, { type: "conversation_context", context: { ...subject, at: lastSegment.end, text: item.context.trim(),
      centralClaimId: central?.id ?? null, current } });
  }
  if (an.episode_summary) emit(sid, { type: "update_summary", kind: "session", id: sid, summary: an.episode_summary });
  const title = fresh.session.title;
  const hasPlaceholderTitle = title === "Folge" || /^(Live-Mitschnitt|Episode)\b/.test(title) ||
    /^Tab-Mithören \d{2}\.\d{2}\.\d{2}, \d{2}:\d{2}$/.test(title);
  if (an.episode_title && hasPlaceholderTitle) {
    meta(sid, { title: an.episode_title });
  }

  for (const id of toCheck) queueCheck(sid, id, { markPending: false, auto: true });
  for (const id of recheck) queueCheck(sid, id, { auto: true });
  const current = getSnapshot(sid)!;
  const through = segs.at(-1)?.end ?? Infinity;
  for (const job of q.waiting) {
    if (job.sid !== sid || job.until === undefined) continue;
    const c = current.claims.find(x => x.id === job.claimId);
    if (!c || through >= job.until || current.claims.some(x => x.start > c.start && x.start <= through && researchGroupKey(x) !== job.group)) {
      job.until = undefined;
    }
  }
  drain();
  return aspectRefs;
}

function applySpeakerAnalysis(sid: string, an: Pick<Analysis, "speaker_names" | "speaker_matches" | "segment_kinds">, requested = false) {
  const s = getSnapshot(sid)!;
  for (const item of an.segment_kinds ?? []) {
    if (s.segments.some((x) => x.id === item.segment_id)) emit(sid, { type: "segment_kind", id: item.segment_id, kind: item.kind, quoted: item.quoted ?? undefined });
  }
  const fresh = getSnapshot(sid)!;
  for (const n of an.speaker_names) {
    if (n.speaker_id.endsWith("_sp-1")) continue;
    const sp = fresh.speakers.find((x) => x.id === n.speaker_id);
    const name = n.name.trim();
    const alreadyNamed = s.session.source === "live" && !requested && fresh.speakers.some((other) =>
      other.id !== n.speaker_id && other.name?.toLowerCase() === name.toLowerCase() &&
      speakerRun(sid, other.id) !== speakerRun(sid, n.speaker_id));
    if (sp && !sp.name && name && !alreadyNamed) emit(sid, { type: "rename_speaker", id: sp.id, name });
  }
  // Live-Verbindungen werden automatisch nur anhand des belegten Transkript-Überlapps zugeordnet.
  if (s.session.source === "live" && !requested) return;
  // Kontextuelle Treffer aus der ausdrücklich angeforderten Sprecherprüfung.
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
    if (getSnapshot(sid)) applySpeakerAnalysis(sid, result.analysis, true);
  } catch (e) {
    addClaudeCost(sid, "Sprecherzuordnung", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e });
    throw e;
  } finally { speakerRepairs.delete(sid); }
}

async function finish(r: Runner) {
  if (!runners.has(r.sessionId)) return;
  const s = getSnapshot(r.sessionId);
  if (!s) return;
  if (s.topics.length) {
    meta(r.sessionId, { progress: "Abschluss-Durchlauf …" });
    try {
      await runAnalysis(r.sessionId, [], true, r.controller.signal);
    } catch (e) {
      if (r.controller.signal.aborted) return;
      const limited = limitRetryAt(e, "Gliederung", r.sessionId);
      if (limited) {
        r.retryAt = limited;
        showPause(r.sessionId, limited);
        return;
      }
      console.error("[pipeline] Abschluss fehlgeschlagen", e);
    }
  }
  if (r.controller.signal.aborted || !r.ended || r.backlog.length) return;
  clearInterval(r.timer);
  releaseChecks(r.sessionId);
  meta(r.sessionId, { status: "done", progress: "" });
  if (runners.get(r.sessionId) === r) runners.delete(r.sessionId);
  refreshOverview(r.sessionId, true);
  scheduleAssessments(r.sessionId);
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
  if (runners.has(sid)) return;
  const r = makeRunner(sid);
  if (s.session.mode === "follow") {
    r.gate = 0;
    followPositions.set(sid, 0);
  }
  meta(sid, { status: "running", progress: "Transkribiere die Folge … (dauert meist unter einer Minute)" });
  try {
    // Einmal herunterladen: Deepgram und Player bekommen dieselbe Datei. Sonst kann der Anbieter bei jedem
    // Abruf andere Werbung einspielen, und Transkript und Ton laufen auseinander.
    let segments = savedTranscript(sid);
    if (!segments) {
      let file = episodeFile(sid);
      if (!file) {
        meta(sid, { progress: "Lade die Folge herunter …" });
        try {
          file = await downloadEpisode(sid, s.session.audioUrl, r.controller.signal);
          meta(sid, { audioFile: file.type, audioOffset: 0 });
        } catch (e) {
          r.controller.signal.throwIfAborted();
          console.warn("[episode] Download fehlgeschlagen, Deepgram lädt selbst:", e);
        }
        meta(sid, { progress: "Transkribiere die Folge … (dauert meist unter einer Minute)" });
      }
      const result = file ? await transcribeFile(file.path, file.type, r.controller.signal) : await transcribeUrl(s.session.audioUrl, r.controller.signal);
      r.controller.signal.throwIfAborted();
      addFileTranscriptionCost(sid, result.duration / 60);
      segments = result.segments;
      if (!segments.length) throw new Error("Im Audio wurde keine Sprache erkannt.");
      saveTranscript(sid, segments);
    }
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
  let r = runners.get(sid);
  // Nach einem Server-Neustart fehlt der Runner einer Mitlauf-Folge: Sobald der Player wieder meldet, geht es
  // von selbst weiter (statt „Unterbrochen“ mit Knopf zum Fortsetzen).
  const s = r ? null : getSnapshot(sid);
  if (s && s.session.mode === "follow") {
    if (s.session.status === "error" && s.session.progress === INTERRUPTED) {
      retrySession(sid, t);
      return;
    }
    if (s.session.status === "running") {
      void startEpisode(sid, true);
      r = runners.get(sid);
    }
  }
  followPositions.set(sid, t);
  drain();
  // Beim Mitlaufen wächst das Gehörte; die Einordnung folgt ihm.
  scheduleAssessments(sid);
  if (r) {
    r.gate = Math.max(r.gate, t + 120);
    void pump(r);
  }
}

/** Nach Aufladen/Verbindungsfehlern fehlende Arbeit fortsetzen, erfolgreiche Ergebnisse behalten. */
export function retrySession(sid: string, playhead = 0) {
  const s = getSnapshot(sid);
  if (!s || s.session.source === "demo") throw new Error("Folge nicht gefunden.");
  if (s.session.contextStatus === "error" || (s.session.contextStatus === "running" && !researches.has(sid))) {
    resumeResearch(sid, s);
  }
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
    if (s.session.mode === "follow") {
      followPositions.set(sid, playhead);
      r.gate = Math.max(r.gate, playhead + 120);
    }
    void pump(r);
  }
  let queued = 0;
  for (const c of s.claims) {
    if ((s.session.mode !== "follow" || c.start <= playhead) && c.verdict === "unchecked" && c.reasoning.startsWith("Prüfung fehlgeschlagen:") && !busyClaim(c.id)) {
      enqueueCheck(sid, c.id);
      queued++;
    }
  }
  return queued;
}

// ---------------------------------------------------------------- Live

function liveRunner(sid: string) {
  const current = runners.get(sid);
  if (current) return current;
  const snapshot = getSnapshot(sid)!;
  const r = makeRunner(sid);
  r.backlog = snapshot.segments.filter((seg) => seg.end > (snapshot.session.analyzedUntil ?? 0));
  r.shown = new Set(snapshot.segments.map((seg) => seg.id));
  meta(sid, { status: "running", progress: "Höre zu …" });
  return r;
}

export function receiveLiveBatch(sid: string, batch: LiveBatch) {
  const result = saveLiveBatch(sid, batch);
  const old = runners.get(sid);
  // Eine wiederholte Abschlussbestätigung darf eine fertige Folge nicht wieder öffnen.
  if (!old && result.closed && getSnapshot(sid)?.session.status === "done") return;
  const r = liveRunner(sid);
  if (old) {
    r.backlog = r.backlog.flatMap((seg) => result.replaced.get(seg.id) ?? [seg]);
    r.backlog.push(...result.appended);
    if (r.refinement && !r.busy) r.refinement = r.refinement.flatMap((seg) => result.replaced.get(seg.id) ?? [seg]);
    for (const parts of result.replaced.values()) for (const part of parts) r.shown.add(part.id);
    for (const seg of result.appended) r.shown.add(seg.id);
  }
  if (result.replaced.size || batch.duration !== undefined) publishResync(sid);
  else {
    for (const speaker of result.speakers) publish(sid, { type: "add_speaker", speaker });
    for (const segment of result.appended) publish(sid, { type: "add_segment", segment });
  }
  if (result.closed) stopLive(sid);
  else {
    r.ended = false;
    r.lastLiveAt = Date.now();
    void pump(r);
  }
}

export function liveHeartbeat(sid: string, run: string, text: string, speaker: number | null) {
  const state = liveRun(sid, run);
  if (state?.closed) return;
  const r = liveRunner(sid);
  r.ended = false;
  r.lastLiveAt = Date.now();
  const snapshot = getSnapshot(sid)!;
  const pending = state?.pending ?? [];
  const confirmed = pending.map((w) => w.punctuated_word ?? w.word).join(" ");
  const pendingSpeakers = new Set(pending.map((w) => w.speaker ?? null));
  if (text) pendingSpeakers.add(speaker);
  const label = pendingSpeakers.size === 1 ? [...pendingSpeakers][0] : null;
  const voice = label === null ? null : state?.mapped?.[label] ?? `${sid}_${run}_sp${label}`;
  publish(sid, { type: "interim", text: [confirmed, text].filter(Boolean).join(" "), speakerId: voice && (snapshot.speakers.some((x) => x.id === voice) || snapshot.speakerAliases?.[voice]) ? voice : null });
}

export function stopLive(sid: string) {
  const r = liveRunner(sid);
  if (r.ended) return;
  r.ended = true;
  publish(sid, { type: "interim", text: "", speakerId: null });
  meta(sid, { progress: "Werte die letzten Sätze aus …" });
  void pump(r);
}

// ---------------------------------------------------------------- Faktencheck-Warteschlange

interface CheckQueue {
  /** auto = von der Prüfstufe ausgelöst (nicht per Klick) */
  waiting: { sid: string; claimId: string; auto?: boolean; group?: string; until?: number; heardAt?: number; through?: number; /** Abo-Limit: nicht vor diesem Zeitpunkt starten */ notBefore?: number; /** Nachprüfung mit mittlerem Aufwand */ careful?: boolean; /** Kontrollprüfung: bisheriges Urteil */ control?: Claim["verdict"] }[];
  running: number;
  active: Set<string>;
}
// Mitlaufen: Die Gliederung läuft dem Player voraus. Automatische Prüfungen starten schon vorab, sobald der Fakt
// höchstens PREFETCH Sekunden vor dem Player liegt, damit das Ergebnis beim Hören schon da ist (der Ticker zeigt
// Fakten erst ab ihrer Stelle). Bereits Gehörtes hat Vorrang.
const PREFETCH = 120;
const followPositions = ((g as typeof g & { __followPositions?: Map<string, number> }).__followPositions ??= new Map());
const heard = (job: CheckQueue["waiting"][number]) =>
  job.heardAt === undefined || job.heardAt <= (followPositions.get(job.sid) ?? 0);
const inReach = (job: CheckQueue["waiting"][number]) =>
  job.heardAt === undefined || job.heardAt <= (followPositions.get(job.sid) ?? 0) + PREFETCH;
const q: CheckQueue = (g.__checkQ ??= { waiting: [], running: 0, active: new Set() });
const checkJobs = (g.__checkJobs ??= new Map());
const busyClaim = (id: string) => q.active.has(id) || q.waiting.some((x) => x.claimId === id);
const PARALLEL = 3;
/** Letzter erfolgreicher Befund je Fakt: bleibt erhalten, falls eine erneute Prüfung fehlschlägt. */
const prevChecks: Map<string, Extract<Op, { type: "set_check" }>> = (g.__prevChecks ??= new Map());

interface CheckOptions {
  markPending?: boolean;
  auto?: boolean;
  batch?: string;
  through?: number;
  careful?: boolean;
  control?: Claim["verdict"];
}

export function enqueueCheck(sid: string, claimId: string, options: Pick<CheckOptions, "markPending" | "through"> = {}) {
  queueCheck(sid, claimId, options);
  const waiting = q.waiting.find(job => job.sid === sid && job.claimId === claimId);
  if (waiting) {
    waiting.until = undefined;
    waiting.group = undefined;
    waiting.heardAt = undefined;
    waiting.through = options.through;
    waiting.auto = false;
  }
  drain();
}

function releaseChecks(sid: string) {
  for (const job of q.waiting) if (job.sid === sid) job.until = undefined;
  drain();
}

/** A manual batch owns exactly the open IDs shown by one click, even while other batches are waiting. */
export function enqueueTopic(sid: string, topicId: string, requested: Set<string>, subject?: ConversationSubject, through = Infinity) {
  const snapshot = getSnapshot(sid);
  if (!snapshot) return 0;
  const batch = newId("batch");
  let count = 0;
  for (const c of claimsOfTopic(snapshot, topicId)) {
    if (c.start > through || !requested.has(c.id) || !isOpenClaim(c) || busyClaim(c.id)) continue;
    const owner = subjectOf(snapshot, c);
    if (subject && (!owner || !sameSubject(subject, owner))) continue;
    queueCheck(sid, c.id, { batch, through });
    count++;
  }
  drain();
  return count;
}

function queueCheck(sid: string, claimId: string, { markPending = true, auto = false, batch, through, careful, control }: CheckOptions) {
  if (busyClaim(claimId)) return;
  const s = getSnapshot(sid);
  const c = s?.claims.find(x => x.id === claimId);
  if (!s || !c) return;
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
  let group = batch ?? (auto && c.researchGroup ? researchGroupKey(c) : undefined);
  if (auto) {
    // Gemeinsam prüfen: Wartet eine Aussage zum selben Sachverhalt, teilen sich beide eine Recherche.
    const partners = partnersOf(sid, claimId);
    const partner = q.waiting.find(job => job.sid === sid && job.auto && partners.includes(job.claimId));
    if (partner) group = partner.group ??= `gemeinsam:${partner.claimId}`;
  }
  const collecting = group && auto && runners.has(sid);
  q.waiting.push({ sid, claimId, auto, group, through, careful, control, heardAt: auto && s.session.mode === "follow" ? c.start : undefined, until: collecting ? c.start + 45 : undefined });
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
  enqueueCheck(sid, claim.id, { markPending: false });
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

let drainTimer: ReturnType<typeof setTimeout> | undefined;

/** Wartende Prüfungen bleiben am Abo-Limit in der Schlange und starten kurz nach der Gliederung von selbst. */
function holdPaused() {
  const active = pauseActive();
  if (!active && !q.waiting.some(job => job.notBefore)) return;
  const pauses = new Map<string, number | undefined>();
  let next = Infinity;
  for (const job of q.waiting) {
    if (!pauses.has(job.sid)) {
      const s = active ? getSnapshot(job.sid) : null;
      const pause = s && pauseFor("Faktencheck", s);
      pauses.set(job.sid, pause ? pause.resumeAt + 5_000 : undefined);
    }
    job.notBefore = pauses.get(job.sid) ?? job.notBefore;
    if ((job.notBefore ?? 0) > Date.now()) next = Math.min(next, job.notBefore!);
  }
  clearTimeout(drainTimer);
  if (!Number.isFinite(next)) return;
  drainTimer = setTimeout(drain, Math.min(next - Date.now() + 100, 2 ** 31 - 1));
  drainTimer.unref?.();
}

function drain() {
  holdPaused();
  while (q.running < PARALLEL && q.waiting.length) {
    const activeJobs = [...checkJobs.values()];
    const startable = (job: CheckQueue["waiting"][number]) => job.until === undefined && !((job.notBefore ?? 0) > Date.now()) && !q.active.has(job.claimId) &&
      !activeJobs.some(active => job.group && active.sid === job.sid && active.group === job.group);
    let index = q.waiting.findIndex(job => startable(job) && heard(job));
    if (index < 0) index = q.waiting.findIndex(job => startable(job) && inReach(job));
    if (index < 0) break;
    const [job] = q.waiting.splice(index, 1);
    const siblings = job.group ? q.waiting.filter(x => x.sid === job.sid && x.group === job.group && inReach(x)).slice(0, 7) : [];
    q.waiting = q.waiting.filter(x => !siblings.includes(x));
    const jobs = [job, ...siblings];
    const ids = jobs.map(x => x.claimId);
    q.running++;
    const controller = new AbortController();
    for (const id of ids) {
      q.active.add(id);
      checkJobs.set(id, { sid: job.sid, startedAt: Date.now(), controller, group: job.group });
    }
    // Vorab-Prüfung: Transkript bis knapp hinter die Stelle des Fakts mitgeben
    const through = job.through ?? (job.heardAt !== undefined ? Math.max(followPositions.get(job.sid) ?? 0, ...[job, ...siblings].map(x => (x.heardAt ?? 0) + 30)) : undefined);
    void runCheck(job.sid, jobs, controller.signal, through).finally(() => {
      q.running--;
      for (const id of ids) {
        q.active.delete(id);
        checkJobs.delete(id);
      }
      drain();
    });
  }
}

async function runCheck(sid: string, jobs: CheckQueue["waiting"], signal: AbortSignal, through = Infinity) {
  const ids = jobs.map(job => job.claimId);
  const snapshot = getSnapshot(sid);
  if (!snapshot) return;
  const s = Number.isFinite(through) ? {
    ...snapshot,
    claims: snapshot.claims.filter(c => c.start <= through),
    segments: snapshot.segments.filter(seg => seg.start <= through),
    contexts: snapshot.contexts?.filter(c => c.at <= through),
    // The undated editorial summary may cover the entire episode.
    topics: snapshot.topics.map(t => ({ ...t, summary: "" })),
  } : snapshot;
  const t0 = Date.now();
  const fast = effectiveCheck(s.session).forceFast;
  const linkedIds = ids.flatMap(id => partnersOf(sid, id)).filter(id => !ids.includes(id));
  const extras = { careful: jobs.some(job => job.careful), linkedIds, covered: (cases: Parameters<typeof covered>[1]) => covered(sid, cases) };
  try {
    const { results, cost, excerptsOnly } = ids.length > 1 ? await checkClaims(s, ids, fast, signal, extras)
      : await checkClaim(s, ids[0], fast, signal, extras).then(({ result, ...rest }) => ({ results: new Map([[ids[0], result]]), ...rest }));
    addClaudeCost(sid, "Faktencheck", cost, { startedAt: t0, refs: checkRefs(s, ids) });
    if (signal.aborted) return;
    for (const claimId of ids) {
      const original = s.claims.find(c => c.id === claimId)!;
      const latest = getSnapshot(sid)?.claims.find(c => c.id === claimId);
      if (!latest) continue;
      if (original.text !== latest.text || original.quote !== latest.quote || original.userNote !== latest.userNote) {
        // Die nächste Runde startet nach Freigabe der aktiven Gruppe im finally des Jobs.
        q.waiting.push({ sid, claimId, through });
        continue;
      }
      const result = results.get(claimId);
      if (!result) {
        restoreCheck(sid, claimId, "Für diese Aussage fehlte ein eindeutiges, belegtes Prüfergebnis.");
        continue;
      }
      prevChecks.delete(claimId);
      emit(sid, { type: "set_check", claimId, ...result, checkedAt: new Date().toISOString() });
      const job = jobs.find(x => x.claimId === claimId)!;
      if (job.control) recordControl(sid, claimId, job.control, result.verdict);
      if (job.careful) continue;
      const again = Number.isFinite(through) ? { through, careful: true } : { careful: true };
      if (excerptsOnly && !fast && needsControl()) void recheckLater(sid, claimId, { ...again, control: result.verdict });
      else void doubtful(sid, { ...original, ...result }, !fast).then(doubt => { if (doubt) void recheckLater(sid, claimId, again); })
        .catch(e => console.warn("[decisions] Zweitmeinung übersprungen", e));
    }
  } catch (e) {
    addClaudeCost(sid, "Faktencheck", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e, refs: checkRefs(s, ids) });
    if (signal.aborted) return;
    const limited = limitRetryAt(e, "Faktencheck", sid);
    if (limited) {
      // Kein Fehlschlag: Die Aussagen bleiben „Wird geprüft“ und kommen nach dem Limit wieder dran.
      q.waiting.unshift(...jobs.map(job => ({ ...job, notBefore: limited + 5_000 })));
      return;
    }
    const msg = friendlyError(e);
    console.error("[check]", ids, e);
    for (const id of ids) restoreCheck(sid, id, msg);
  }
}

/** Reiht eine Nachprüfung ein, sobald der laufende Auftrag die Aussage freigegeben hat. Das Ergebnis bleibt bis dahin sichtbar. */
async function recheckLater(sid: string, claimId: string, options: CheckOptions) {
  await new Promise(resolve => setTimeout(resolve, 0));
  if (!getSnapshot(sid)) return;
  queueCheck(sid, claimId, options);
  drain();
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

const INTERRUPTED = "Unterbrochen (Server wurde neu gestartet).";

/** Nach einem Server-Neustart hängen gebliebene Zustände aufräumen. */
export function recoverStale(sid: string) {
  if (runners.has(sid)) return;
  const s = getSnapshot(sid);
  if (!s || s.session.source === "demo") return;
  const wasPaused = s.session.status === "running" && s.session.progress.startsWith(PAUSED);
  if (s.session.status === "running") meta(sid, { status: "error", progress: INTERRUPTED });
  for (const c of s.claims) if (c.verdict === "pending" && !busyClaim(c.id)) queueCheck(sid, c.id, { markPending: false, auto: true });
  releaseChecks(sid);
  // In einer Abo-Pause unterbrochen: ohne Knopfdruck fortsetzen. Beim Mitlaufen übernimmt das der Player.
  if (wasPaused && s.session.mode !== "follow") retrySession(sid);
}

/** Live-Session abschließen – mit laufender Aufnahme wie „Stopp“, sonst sofort. */
export function endLive(sid: string) {
  const r = runners.get(sid);
  if (r) return stopLive(sid);
  meta(sid, { status: "done", progress: "" });
}

/** Laufende Verarbeitung abbrechen (vor dem Löschen). */
export function cancelSession(sid: string) {
  followPositions.delete(sid);
  clearTimeout(assessing.get(sid)?.timer);
  assessing.delete(sid);
  failedRunners.delete(sid);
  // Drop waiting work before aborting active requests, whose cleanup drains the queue.
  q.waiting = q.waiting.filter((x) => x.sid !== sid);
  for (const job of checkJobs.values()) if (job.sid === sid) job.controller.abort();
  researches.get(sid)?.controller.abort();
  for (const [key, { timer }] of postponed) if (key.startsWith(`${sid}|`)) {
    clearTimeout(timer);
    postponed.delete(key);
  }
  const r = runners.get(sid);
  if (r) {
    r.controller.abort();
    clearInterval(r.timer);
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
  const worth = worthOf();
  for (const c of s.claims) {
    if (c.verdict !== "unchecked" || c.aside || worth(c) < threshold) continue;
    if (c.type === "opinion" || c.type === "forecast") continue;
    if (busyClaim(c.id)) continue;
    queueCheck(sid, c.id, { auto: true });
    n++;
  }
  drain();
  return n;
}

// ---------------------------------------------------------------- Aktivitätsanzeige

export interface Activity {
  /** Ende des Abo-Limits (ms), solange Prüfungen oder Gliederung darauf warten */
  pausedUntil: number | null;
  subscription: ReturnType<typeof subscriptionActivity>;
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
    /** Mitlaufen: Gliederung folgt dem Player; gegliedert bis hierhin (Sekunden) */
    following?: boolean;
    gliedertBis?: number;
    pausedUntil: number | null;
    progress: string;
  }[];
  checks: { sid: string; claimId: string; text: string; sessionTitle: string; runningFor: number | null; /** Mitlaufen: wartet, bis der Player diese Stelle (Sekunden) erreicht */ untilHeard?: number }[];
  research: { sid: string; title: string; runningFor: number }[];
  /** Laufende Aufträge „Genauer gliedern“ */
  detailing: { sid: string; title: string; scope: string; runningFor: number }[];
  /** Übersichten, die gerade geschrieben werden */
  summarizing: { sid: string; title: string; runningFor: number }[];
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
      listening: !r.ended && !!r.lastLiveAt && now - r.lastLiveAt < 5000,
      analyzingFor: r.analyzingSince ? Math.round((now - r.analyzingSince) / 1000) : null,
      waitingAudio: Math.round(waiting),
      ...(s.session.mode === "follow" ? { following: true, gliedertBis: s.session.analyzedUntil ?? 0 } : {}),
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
    ...q.waiting.map((w) => ({ sid: w.sid, claimId: w.claimId, ...text(w.sid, w.claimId), runningFor: null, ...(inReach(w) ? {} : { untilHeard: w.heardAt }) })),
  ];
  const outlining: Activity["detailing"] = [...detailing].map(([sid, job]) => ({
    sid, title: getSnapshot(sid)?.session.title ?? "?", scope: job.scope, runningFor: Math.round((now - job.startedAt) / 1000),
  }));
  const writing: Activity["summarizing"] = [...summarizing].map(([sid, startedAt]) => ({
    sid, title: getSnapshot(sid)?.session.title ?? "?", runningFor: Math.round((now - startedAt) / 1000),
  }));
  const pause = stagePause("Faktencheck") ?? stagePause("Gliederung");
  return { pausedUntil: pause?.until ?? null, sessions, checks, research: researchActivity(), detailing: outlining, summarizing: writing, subscription: subscriptionActivity(now) };
}

// ---------------------------------------------------------------- Übersicht

const summarizing: Map<string, number> = ((g as { __summarizing?: Map<string, number> }).__summarizing ??= new Map());

/** Schreibt die Übersicht der Folge neu. Die vorige bleibt stehen, wenn es misslingt. */
export async function makeOverview(sid: string) {
  const s = getSnapshot(sid);
  if (!s) throw new Error("Folge nicht gefunden.");
  if (!s.claims.length) throw new Error("Für eine Übersicht fehlen noch Aussagen.");
  if (summarizing.has(sid)) throw new Error("Die Übersicht wird gerade schon geschrieben.");
  summarizing.set(sid, Date.now());
  const t0 = Date.now();
  try {
    let result: Awaited<ReturnType<typeof writeOverview>>;
    try {
      result = await writeOverview(s, runners.get(sid)?.controller.signal);
    } catch (e) {
      addClaudeCost(sid, "Übersicht", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e });
      throw e;
    }
    if (!getSnapshot(sid)) return;
    addClaudeCost(sid, "Übersicht", result.cost, { startedAt: t0 });
    // Nur Verweise behalten, die es gibt.
    const topics = new Set(s.topics.map((t) => t.id));
    const claims = new Set(s.claims.map((c) => c.id));
    const segments = new Map(s.segments.map(x => [x.id, x.text.replace(/\s+/g, " ")]));
    meta(sid, {
      overview: {
        lead: result.draft.lead.trim(),
        shape: result.draft.shape.trim(),
        sections: result.draft.sections.map((x) => ({
          title: x.title.trim(),
          note: x.note.trim(),
          items: x.items.filter((i) => i.text.trim()).map((i) => ({
            who: i.who.trim(),
            text: i.text.trim(),
            quote: i.segment && segments.get(i.segment)?.includes(i.quote.trim().replace(/\s+/g, " ")) ? i.quote.trim() : "",
            segmentId: i.segment && segments.has(i.segment) ? i.segment : null,
            kind: i.kind,
            topicId: i.topic && topics.has(i.topic) ? i.topic : null,
            claimIds: [...new Set(i.claims)].filter((c) => claims.has(c)),
          })),
        })).filter((x) => x.items.length),
        basis: Object.fromEntries(s.claims.map((c) => [c.id, c.verdict])),
        through: s.session.analyzedUntil,
      },
    });
  } finally {
    summarizing.delete(sid);
  }
}

/**
 * Hält eine einmal angelegte Übersicht mit dem Gespräch mit: nach jedem Kontrolldurchgang und zum Abschluss.
 * Bei aktiver Kostenbremse nur zum Abschluss.
 */
function refreshOverview(sid: string, final: boolean) {
  const s = getSnapshot(sid);
  if (!s?.session.overview || summarizing.has(sid) || !claudeReady(undefined, "Übersicht", s.session.aiProfile)) return;
  if (!final && (s.session.throttle === "on" || s.session.mode === "complete" ||
    s.session.analyzedUntil - s.session.overview.through < 720)) return;
  const pause = pauseFor("Übersicht", s);
  if (pause) return postpone(sid, "Übersicht", pause.resumeAt, () => refreshOverview(sid, final));
  makeOverview(sid).catch((e) => {
    const limited = limitRetryAt(e, "Übersicht", sid);
    if (limited) return postpone(sid, "Übersicht", limited, () => refreshOverview(sid, final));
    console.error("[pipeline] Übersicht fehlgeschlagen", e);
    emit(sid, { type: "session_meta", patch: {}, error: `Die Übersicht konnte nicht aktualisiert werden: ${friendlyError(e)} Der bisherige Stand bleibt erhalten. Du kannst es mit „Jetzt aktualisieren“ erneut versuchen.` });
  });
}

// ---------------------------------------------------------------- Einordnung der Gesprächsthemen

interface AssessState { timer?: ReturnType<typeof setTimeout>; timerFrom?: number; timerAt?: number; running?: string; last: Map<string, number>; failedBasis?: Map<string, string> }
const assessing: Map<string, AssessState> = ((g as { __assessing?: Map<string, AssessState> }).__assessing ??= new Map());
/** Sammelt Änderungen, bevor die Einordnung neu geschrieben wird. */
const ASSESS_DELAY = 15_000;
/** Ein Thema wird automatisch höchstens so oft neu eingeordnet. */
const ASSESS_GAP = 180_000;

function assessStateOf(sid: string) {
  let st = assessing.get(sid);
  if (!st) assessing.set(sid, st = { last: new Map() });
  return st;
}

/**
 * Bis wohin eingeordnet wird: beim Mitlaufen nur das schon Gehörte (die Gliederung läuft dem Player voraus),
 * sonst alles. null = Playerposition noch unbekannt.
 */
function assessThrough(s: Snapshot): number | null {
  if (s.session.mode !== "follow" || s.session.source !== "episode") return Infinity;
  return followPositions.get(s.session.id) ?? null;
}

/** Stand der Folge bis `through`, wie ihn der Hörer kennt. */
function heardSnapshot(s: Snapshot, through: number): Snapshot {
  if (!Number.isFinite(through)) return s;
  return { ...s, claims: s.claims.filter(c => c.start <= through), segments: s.segments.filter(x => x.start <= through), contexts: s.contexts?.filter(c => c.at <= through) };
}

/** Gesprächsthemen der Folge mit den Fakten, die in ihre Einordnung eingehen. */
function assessableTopics(s: Snapshot) {
  const seen = new Map<string, ConversationSubject>();
  for (const c of s.claims) {
    const subject = subjectOf(s, c);
    if (subject) seen.set(subjectKey(subject), subject);
  }
  return [...seen.values()].flatMap((subject) => {
    const card = conversationTopic(s, subject, s.claims);
    if (!card) return [];
    const members = assessedMembers(card.members);
    return members.length >= 2 ? [{ subject, title: card.title, members }] : [];
  });
}

/**
 * Hält die Einordnung (These des Beitrags, tragen die Fakten sie?) laufend aktuell:
 * nach neuen Fakten, neuen Urteilen und Umbauten der Gliederung, gesammelt und nacheinander.
 */
export function scheduleAssessments(sid: string, delay = ASSESS_DELAY) {
  const st = assessStateOf(sid);
  if (st.timer || st.running) return;
  st.timerFrom = Date.now();
  st.timerAt = st.timerFrom + delay;
  st.timer = setTimeout(() => {
    st.timer = undefined;
    st.timerFrom = st.timerAt = undefined;
    void assessNext(sid);
  }, delay);
  st.timer.unref?.();
}

async function assessNext(sid: string) {
  let s = getSnapshot(sid);
  const st = assessStateOf(sid);
  if (st.running || !s || s.session.source === "demo" || !claudeReady(undefined, "Einordnung", s.session.aiProfile)) return;
  const through = assessThrough(s);
  if (through === null) return;
  const pause = pauseFor("Einordnung", s);
  if (pause) return scheduleAssessments(sid, pause.resumeAt - Date.now() + ASSESS_DELAY);
  s = heardSnapshot(s, through);
  const current = tickerAt(s, { mode: "all", speakerId: null }, false, "time").current;
  const live = s.session.status === "running";
  const now = Date.now();
  let wait = Infinity;
  const due = assessableTopics(s).filter(({ subject, members }) => {
    const previous = assessmentOf(s, subject);
    // Wurde zuletzt nur der Stand übernommen, folgt nach dem Ende des Gesprächsstrangs eine vollständige Fassung.
    const catchUp = !!previous?.carried && !(live && current && sameSubject(current, subject));
    // Die erste These wartet nicht auf laufende Prüfungen, sonst bliebe das laufende Thema lange ohne.
    if ((previous && members.some(c => c.verdict === "pending")) || !(catchUp || assessmentStale(previous, members))) return false;
    const key = subjectKey(subject);
    if (st.failedBasis?.get(key) === assessmentInput(members)) return false;
    if (s.session.throttle === "on" && live && previous && current && sameSubject(current, subject)) return false;
    const remaining = (st.last.get(key) ?? 0) + ASSESS_GAP - now;
    if (remaining <= 0) return true;
    wait = Math.min(wait, remaining);
    return false;
  });
  if (!due.length) {
    if (Number.isFinite(wait)) scheduleAssessments(sid, wait);
    return;
  }
  // Das laufende Thema zuerst, sonst das älteste.
  const next = due.find(({ subject }) => current && sameSubject(current, subject)) ?? due[0];
  const previous = assessmentOf(s, next.subject);
  try {
    if (previous && live && current && sameSubject(current, next.subject) && !await assessmentChanged(sid, previous, next.members)) {
      scheduleAssessments(sid, 2_000);
      return;
    }
    await assessSubject(sid, next.subject);
  } catch (e) {
    console.error("[pipeline] Einordnung fehlgeschlagen", e);
  }
  scheduleAssessments(sid, 2_000);
}

/** Einordnung bei Bedarf: Ändert sich nichts Wesentliches, gilt die vorhandene Fassung für den neuen Stand. */
async function assessmentChanged(sid: string, previous: TopicAssessment, members: Claim[]) {
  const st = assessStateOf(sid);
  const key = st.running = subjectKey(previous);
  try {
    if (await needsAssessment(sid, previous, members)) return true;
  } finally {
    st.running = undefined;
  }
  if (!getSnapshot(sid)) return false;
  st.last.set(key, Date.now());
  emit(sid, { type: "topic_assessment", assessment: { ...previous, carried: true,
    basis: Object.fromEntries(members.map(c => [c.id, c.verdict])), through: Math.max(...members.map(c => c.start)) } });
  return false;
}

function assessmentInput(members: Claim[]) {
  return JSON.stringify(members.map(c => [c.id, c.text, c.verdict, c.finding, c.checkedAt]));
}

/** Ordnet ein Gesprächsthema sofort ein. Die vorige Einordnung bleibt stehen, wenn es misslingt. */
export async function assessSubject(sid: string, subject: ConversationSubject, heard?: number) {
  const full = getSnapshot(sid);
  if (!full) throw new Error("Folge nicht gefunden.");
  const through = assessThrough(full) ?? heard ?? null;
  if (through === null) throw new Error("Die Wiedergabeposition ist noch nicht bekannt. Starte kurz den Player.");
  const s = heardSnapshot(full, through);
  const st = assessStateOf(sid);
  const key = subjectKey(subject);
  if (st.running) throw new Error("Gerade wird schon eine Einordnung geschrieben.");
  const topic = assessableTopics(s).find((x) => sameSubject(x.subject, subject));
  if (!topic) throw new Error("Für die Einordnung fehlen noch Aussagen zu diesem Gesprächsstrang.");
  st.running = key;
  st.last.set(key, Date.now());
  const t0 = Date.now();
  try {
    let result: Awaited<ReturnType<typeof assessTopic>>;
    try {
      result = await assessTopic(s, subject, topic.title, topic.members, runners.get(sid)?.controller.signal, assessmentOf(full, subject));
    } catch (e) {
      // Nach einem Abo-Limit mit demselben Stand erneut versuchen, nach anderen Fehlern erst bei Neuem.
      if (!limitRetryAt(e, "Einordnung", sid)) (st.failedBasis ??= new Map()).set(key, assessmentInput(topic.members));
      addClaudeCost(sid, "Einordnung", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e, refs: { topicId: subject.ownerId, researchGroup: subject.researchGroup, claimIds: topic.members.map((c) => c.id) } });
      throw e;
    }
    st.failedBasis?.delete(key);
    addClaudeCost(sid, "Einordnung", result.cost, { startedAt: t0, refs: { topicId: subject.ownerId, researchGroup: subject.researchGroup, claimIds: topic.members.map((c) => c.id) } });
    if (!getSnapshot(sid)) return;
    const ids = new Set(topic.members.map((c) => c.id));
    const keyClaimIds = [...new Set(result.draft.key_claims)].filter(id => ids.has(id)).slice(0, 4);
    const bearing = keyClaimIds.length ? topic.members.filter(c => keyClaimIds.includes(c.id)) : topic.members;
    const hasEvidence = bearing.some(c => ["true", "partly", "misleading", "false"].includes(c.verdict));
    emit(sid, { type: "topic_assessment", assessment: {
      ...subject,
      thesis: result.draft.thesis.trim(),
      points: result.draft.points.map((x) => x.trim()).filter(Boolean),
      kind: result.draft.kind,
      who: result.draft.who.trim(),
      thesisNote: result.draft.thesis_note.trim(),
      support: hasEvidence ? result.draft.support : "open",
      supportNote: hasEvidence ? result.draft.support_note.trim() : "Zu den Aussagen, auf denen die Einordnung beruht, fehlen belastbare Prüfergebnisse.",
      keyClaimIds,
      basis: Object.fromEntries(topic.members.map((c) => [c.id, c.verdict])),
      // Startzeit des letzten Fakts, vergleichbar mit der Playerposition der Ansicht.
      through: Math.max(...topic.members.map((c) => c.start)),
      at: new Date().toISOString(),
    } });
  } finally {
    st.running = undefined;
  }
}

// ---------------------------------------------------------------- Rechercheauftrag

type ResearchJob = { promise: Promise<void>; startedAt: number; controller: AbortController; automatic: boolean };
const researches = ((g as { __research?: Map<string, ResearchJob> }).__research ??= new Map<string, ResearchJob>());

function resumeResearch(sid: string, s: Snapshot) {
  const notes = s.session.contextNotes || discoveryNotes({ ...s, session: { ...s.session, contextStatus: "" } }, true);
  if (notes) startResearch(sid, notes, !s.session.contextNotes);
}

/** Recherchiert Kontext zur Folge (Webseite, Shownotes, Personen) – fließt in alle folgenden Gliederungen und Prüfungen ein. */
export function startResearch(sid: string, notes: string, automatic = false) {
  if (researches.has(sid)) return;
  const controller = new AbortController();
  meta(sid, { ...(!automatic ? { contextNotes: notes } : {}), contextStatus: "running" });
  const session = getSnapshot(sid);
  const pause = session && pauseFor("Recherche", session);
  const later = (at: number) => postpone(sid, "Recherche", at, () => startResearch(sid, notes, automatic));
  if (pause) return later(pause.resumeAt);
  const t0 = Date.now();
  let retryWithTab = false;
  const promise = (async () => {
    try {
      const s = getSnapshot(sid);
      if (!s) return;
      const originalNotes = s.session.contextNotes;
      const originalTab = s.session.tabContext;
      const { dossier, cost, discovery } = await researchContext(s, notes, controller.signal, automatic);
      addClaudeCost(sid, "Recherche", cost, { startedAt: t0 });
      if (controller.signal.aborted) return;
      const current = getSnapshot(sid)?.session;
      if (automatic && current?.contextNotes !== originalNotes) {
        meta(sid, { contextStatus: "" });
        return;
      }
      if (automatic && !discovery && !originalTab && current?.tabContext) {
        retryWithTab = true;
        return;
      }
      if (automatic) {
        meta(sid, discovery ? { title: discovery.title, contextDossier: discovery.dossier, contextStatus: "done" } : { contextStatus: "needs_link" });
      } else {
        meta(sid, { contextDossier: dossier, contextStatus: "done" });
      }
    } catch (e) {
      addClaudeCost(sid, "Recherche", (e as { cost?: Spend[] }).cost, { startedAt: t0, error: e });
      if (controller.signal.aborted) return;
      const limited = limitRetryAt(e, "Recherche", sid);
      if (limited) return later(limited);
      if (automatic && e instanceof Error && /\berror_max_turns\b/.test(e.message)) {
        meta(sid, { contextStatus: "needs_link" });
        return;
      }
      console.error("[research]", sid, e);
      emit(sid, { type: "session_meta", patch: { contextStatus: "error" }, error: `Recherche fehlgeschlagen: ${friendlyError(e)}` });
    } finally {
      researches.delete(sid);
      if (retryWithTab && !controller.signal.aborted) {
        meta(sid, { contextStatus: "" });
        const latest = getSnapshot(sid);
        const next = latest && discoveryNotes(latest, true);
        if (next) startResearch(sid, next, true);
      }
    }
  })();
  researches.set(sid, { promise, startedAt: t0, controller, automatic });
}

export function researchActivity() {
  const now = Date.now();
  return [...researches.entries()].map(([sid, r]) => ({ sid, title: getSnapshot(sid)?.session.title ?? "?", runningFor: Math.round((now - r.startedAt) / 1000) }));
}

// ---------------------------------------------------------------- Zeitplan für die Fortschrittskringel

/** Wann sich die regelmäßig überarbeiteten Felder einer Folge als Nächstes aktualisieren. Zeiten in ms (Serveruhr). */
export interface RefreshSchedule {
  now: number;
  /** Nächstes Gliederungsfenster (aktuelles Thema). null = gerade keins geplant */
  outline: { running: boolean; from: number; at: number } | null;
  /** Kontrolldurchgang, gemessen in Gesprächssekunden seit dem letzten */
  review: { running: boolean; done: number; every: number; profile: boolean } | null;
  /** Einordnungen: gesammelter Lauf, laufendes Thema und letzter Lauf je Thema (subjectKey) */
  assess: { running: string | null; timerFrom: number | null; timerAt: number | null; last: Record<string, number>; gap: number; delay: number };
}

/** Klick auf den Kringel am aktuellen Thema: das Gehörte sofort gliedern, ohne aufs volle Fenster zu warten. */
export function outlineNow(sid: string): { started: boolean; reason?: string } {
  const r: Runner | undefined = runners.get(sid);
  if (!r) return { started: false, reason: "Für diese Folge läuft gerade keine Gliederung." };
  if (r.analyzingSince) return { started: false, reason: "Die Gliederung läuft gerade schon." };
  if (!r.backlog.some((x) => x.end <= r.gate)) return { started: false, reason: "Seit der letzten Gliederung ist nichts Neues dazugekommen." };
  r.lastAnalysis = 0;
  r.retryAt = undefined;
  void pump(r);
  return { started: true };
}

export function refreshSchedule(sid: string): RefreshSchedule | null {
  const s = getSnapshot(sid);
  if (!s) return null;
  const now = Date.now();
  const r: Runner | undefined = runners.get(sid);
  let outline: RefreshSchedule["outline"] = null;
  let review: RefreshSchedule["review"] = null;
  if (r && s.session.status === "running" && s.session.mode !== "complete") {
    const reviewing = !!r.reviewingSince;
    if (r.analyzingSince && !reviewing) outline = { running: true, from: r.analyzingSince, at: r.analyzingSince };
    else if (!r.ended || r.backlog.length) {
      const win = !s.topics.length ? FIRST_LISTENING_WINDOW : WINDOW[s.session.mode];
      const ready = r.backlog.filter((x) => x.end <= r.gate);
      const span = ready.length ? ready[ready.length - 1].end - ready[0].start : 0;
      const staleAt = r.lastAnalysis + (s.session.mode === "live" ? 25_000 : 60_000);
      let at = Math.min(staleAt, now + Math.max(0, win - span) * 1000);
      if (r.retryAt && r.retryAt > now) at = r.retryAt;
      outline = { running: false, from: Math.min(r.lastAnalysis, now), at: Math.max(at, now) };
    }
    const profile = !s.session.profile;
    review = {
      running: reviewing,
      done: Math.max(0, (s.session.analyzedUntil ?? 0) - (s.session.reviewedUntil ?? 0)),
      every: profile ? PROFILE_AFTER : s.session.throttle === "on" ? REVIEW_SPAN : REVIEW_EVERY,
      profile,
    };
  }
  const st = assessing.get(sid);
  return {
    now,
    outline,
    review,
    assess: {
      running: st?.running ?? null,
      timerFrom: st?.timerFrom ?? null,
      timerAt: st?.timerAt ?? null,
      last: Object.fromEntries(st?.last ?? []),
      gap: ASSESS_GAP,
      delay: ASSESS_DELAY,
    },
  };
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
  const settings = { ...getSettings(), ...s.session.aiProfile };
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
          refinementSegments: r.refinement?.length ?? 0,
          backlogSec: Math.round(backlogSec),
          window: s.session.mode !== "complete" && !s.topics.length ? FIRST_LISTENING_WINDOW : WINDOW[s.session.mode],
          analyzingForMs: r.analyzingSince ? now - r.analyzingSince : null,
          lastAnalysisAgoMs: r.lastAnalysis ? now - r.lastAnalysis : null,
          retryInMs: r.retryAt && r.retryAt > now ? r.retryAt - now : null,
        }
      : null,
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
      useSubscription: settings.routing?.routes.Faktencheck ? settings.routing.routes.Faktencheck.via === "Abo" : settings.useSubscription,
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

export type DebugInfo = NonNullable<ReturnType<typeof debugInfo>>;
