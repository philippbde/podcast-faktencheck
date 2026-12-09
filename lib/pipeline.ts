import { analyzeChunk, checkClaim, friendlyError, researchContext, type Analysis, type Spend } from "./claude";
import { applyAndPublish, claudeCostOf, getSnapshot, recordUsage, type UsageRow } from "./db";
import { publish } from "./bus";
import { DEEPGRAM_USD_PER_MIN, DeepgramLive, transcribeUrl, type RawSegment } from "./deepgram";
import { getSettings } from "./settings";
import { newId, speakerRun } from "./tree";
import type { Claim, Op, Segment, Session } from "./types";

/**
 * Pro Session ein Runner im Serverprozess. Er nimmt Transkript-Abschnitte entgegen,
 * schiebt sie in Fenstern durch die Claude-Gliederung und reiht prüfwürdige Fakten ein.
 */
interface Runner {
  sessionId: string;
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

const g = globalThis as unknown as { __runners?: Map<string, Runner>; __checkQ?: CheckQueue; __checkJobs?: Map<string, { sid: string; startedAt: number }> };
const runners = (g.__runners ??= new Map());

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
function addClaudeCost(sid: string, purpose: "Gliederung" | "Faktencheck" | "Recherche", spends: Spend[] = []) {
  const rows: UsageRow[] = [];
  for (const x of spends) {
    rows.push({ purpose, service: "Claude", model: x.model, quantity: x.tokens, unit: "Tokens", usd: x.tokensUsd });
    if (x.searches) rows.push({ purpose, service: "Websuche", model: "Claude-Websuche", quantity: x.searches, unit: "Suchen", usd: x.searchUsd });
  }
  recordUsage(sid, rows);
  bumpCost(sid, rows.reduce((n, r) => n + r.usd, 0));
  maybeThrottle(sid);
}

// ---------------------------------------------------------------- Kostenbremse

/** Ab diesen Claude-Kosten (Tokens + Websuche) pro Folge wird sparsamer geprüft. */
export const THROTTLE_CLAUDE_USD = 2;

/** Prüfstufe eine Stufe sparsamer – aber nie unter „Das Wichtigste“ (0,75). */
function stricter(t: number) {
  if (t >= 0.75) return t;
  if (t >= 0.6) return 0.75;
  return 0.6;
}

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
  if (alias) return alias;
  if (!s.speakers.some((x) => x.id === id)) {
    // Nach „Weiter mithören“ fortlaufend weiterzählen (C, D, …), statt alte Buchstaben zu wiederholen.
    const i = run ? s.speakers.length + Object.keys(s.speakerAliases ?? {}).length : n;
    emit(sid, { type: "add_speaker", speaker: { id, label: `Sprecher ${LETTERS[i % 26]}`, name: null, color: i % 4 } });
  }
  return id;
}

function toSegments(sid: string, raw: RawSegment[], run = ""): Segment[] {
  return raw.filter((r) => r.text.trim()).map((r) => ({ id: newId("seg"), speakerId: speakerFor(sid, r.speaker, run), start: r.start, end: r.end, text: r.text.trim() }));
}

// ---------------------------------------------------------------- Analyse-Fenster

/** Wie viel Transkript (Sekunden) Claude auf einmal bekommt. */
// Sekunden Gespräch pro Gliederungsschritt. Live: erstes Thema schon nach ~20 s, danach alle ~40 s.
const WINDOW = { complete: 240, follow: 60, live: 40 };
const FIRST_LIVE_WINDOW = 20;

async function pump(r: Runner) {
  if (r.busy) return;
  r.busy = true;
  try {
    for (;;) {
      const s = getSnapshot(r.sessionId);
      if (!s) return;
      if (r.retryAt && Date.now() < r.retryAt) break;
      const ready = r.backlog.filter((x) => x.end <= r.gate);
      if (!ready.length) break;
      const span = ready[ready.length - 1].end - ready[0].start;
      const win = s.session.mode === "live" && !s.topics.length ? FIRST_LIVE_WINDOW : WINDOW[s.session.mode];
      // Warten, bis ein Fenster voll ist – außer alles ist da oder es ist länger nichts passiert.
      const allIn = r.ended && ready.length === r.backlog.length;
      const stale = Date.now() - r.lastAnalysis > 60_000;
      if (span < win && !allIn && !stale) break;
      const take: Segment[] = [];
      for (const x of ready) {
        if (take.length && x.end - take[0].start > win * 1.25) break;
        take.push(x);
      }
      r.backlog = r.backlog.slice(take.length);
      for (const seg of take) if (!r.shown.has(seg.id)) emit(r.sessionId, { type: "add_segment", segment: seg });
      meta(r.sessionId, { progress: s.session.mode === "complete" ? `Gliedere … ${fmtMin(take[take.length - 1].end)}` : "Gliedere …" });
      r.analyzingSince = Date.now();
      try {
        await runAnalysis(r.sessionId, take, false);
        r.retryAt = undefined;
      } catch (e) {
        r.analyzingSince = undefined;
        // Live nicht abbrechen: Transkript läuft weiter, die Gliederung holt den Abschnitt später nach.
        if (s.session.mode !== "live" || r.ended) throw e;
        r.backlog = [...take, ...r.backlog];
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
    fail(r.sessionId, e);
  } finally {
    r.busy = false;
  }
}

function fmtMin(sec: number) {
  return `${Math.floor(sec / 60)} min`;
}

async function runAnalysis(sid: string, segs: Segment[], final: boolean) {
  // Läuft ein Rechercheauftrag, erst dessen Ergebnis abwarten (höchstens 2 Minuten)
  const pending = researches.get(sid);
  if (pending) await Promise.race([pending.promise, new Promise((r) => setTimeout(r, 120_000))]);
  const s = getSnapshot(sid)!;
  const before = s.segments.filter((x) => !segs.some((y) => y.id === x.id) && x.start < (segs[0]?.start ?? Infinity)).slice(-4);
  let res: { analysis: Analysis; cost: Spend[] };
  try {
    res = await analyzeChunk(s, segs, before, final);
  } catch (e) {
    addClaudeCost(sid, "Gliederung", (e as { cost?: Spend[] }).cost);
    throw e;
  }
  addClaudeCost(sid, "Gliederung", res.cost);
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
      text: c.text,
      quote: c.quote,
      speakerId: seg?.speakerId ?? segs[0]?.speakerId ?? "",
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
  const fresh = getSnapshot(sid)!;
  for (const n of an.speaker_names) {
    const sp = fresh.speakers.find((x) => x.id === n.speaker_id);
    if (sp && !sp.name && n.name.trim()) emit(sid, { type: "rename_speaker", id: sp.id, name: n.name.trim() });
  }
  // KI-Vermutung: neue Stimme nach „Weiter mithören“ = früherer Sprecher. Nur Vorschlag, zusammenlegen tut der Nutzer.
  for (const m of an.speaker_matches) {
    const sp = fresh.speakers.find((x) => x.id === m.speaker_id);
    const target = fresh.speakerAliases?.[m.same_as] ?? m.same_as;
    if (!sp || sp.guess != null || !speakerRun(sid, sp.id) || target === sp.id) continue;
    const t = fresh.speakers.find((x) => x.id === target);
    if (!t || speakerRun(sid, t.id) === speakerRun(sid, sp.id)) continue;
    emit(sid, { type: "speaker_guess", id: sp.id, guess: t.id });
  }
  if (an.episode_summary) emit(sid, { type: "update_summary", kind: "session", id: sid, summary: an.episode_summary });
  if (an.episode_title && /^(Live-Mitschnitt|Episode)\b/.test(fresh.session.title)) meta(sid, { title: an.episode_title });

  for (const id of toCheck) enqueueCheck(sid, id, false, true);
}

async function finish(r: Runner) {
  if (!runners.has(r.sessionId)) return;
  runners.delete(r.sessionId);
  clearInterval(r.timer);
  const s = getSnapshot(r.sessionId);
  if (!s) return;
  if (s.topics.length) {
    meta(r.sessionId, { progress: "Abschluss-Durchlauf …" });
    try {
      await runAnalysis(r.sessionId, [], true);
    } catch (e) {
      console.error("[pipeline] Abschluss fehlgeschlagen", e);
    }
  }
  meta(r.sessionId, { status: "done", progress: "" });
}

function fail(sid: string, e: unknown) {
  const msg = friendlyError(e);
  console.error("[pipeline]", sid, e);
  const r = runners.get(sid);
  if (r) {
    clearInterval(r.timer);
    r.live?.finish();
    runners.delete(sid);
  }
  emit(sid, { type: "session_meta", patch: { status: "error", progress: msg }, error: msg });
}

function makeRunner(sid: string): Runner {
  const r: Runner = { sessionId: sid, backlog: [], shown: new Set(), gate: Infinity, busy: false, ended: false, lastAnalysis: Date.now() };
  runners.set(sid, r);
  // Im Live-Betrieb regelmäßig nachsehen, ob ein Fenster voll ist.
  r.timer = setInterval(() => void pump(r), 10_000);
  return r;
}

// ---------------------------------------------------------------- Episode

export async function startEpisode(sid: string) {
  const s = getSnapshot(sid);
  if (!s?.session.audioUrl) throw new Error("Keine Audio-Adresse");
  const r = makeRunner(sid);
  if (s.session.mode === "follow") r.gate = 0;
  meta(sid, { status: "running", progress: "Transkribiere die Folge … (dauert meist unter einer Minute)" });
  try {
    const { segments, duration } = await transcribeUrl(s.session.audioUrl);
    addDeepgramCost(sid, duration / 60, "prerecorded");
    if (!segments.length) throw new Error("Im Audio wurde keine Sprache erkannt.");
    r.backlog = toSegments(sid, segments);
    r.ended = true;
    meta(sid, { progress: s.session.mode === "follow" ? "Bereit – starte den Player, die Analyse läuft mit." : "Gliedere …" });
    void pump(r);
  } catch (e) {
    fail(sid, e);
  }
}

/** Mitlauf-Modus: der Player meldet seine Position. Claude analysiert bis knapp voraus. */
export function setPlayhead(sid: string, t: number) {
  const r = runners.get(sid);
  if (!r) return;
  r.gate = Math.max(r.gate, t + 120);
  void pump(r);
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
      const segs = toSegments(sid, raw.map((x) => ({ ...x, start: x.start + offset, end: x.end + offset })), run);
      // Live: Text sofort zeigen, die Gliederung folgt im nächsten Analysefenster.
      for (const seg of segs) {
        r.shown.add(seg.id);
        emit(sid, { type: "add_segment", segment: seg });
      }
      r.backlog.push(...segs);
      void pump(r);
    },
    (msg) => fail(sid, new Error(msg)),
    (text, sp) => publish(sid, { type: "interim", text, speakerId: sp === null ? null : speakerFor(sid, sp, run) }),
  );
  meta(sid, { status: "running", progress: "Höre zu …" });
  return r;
}

export function pushLiveAudio(sid: string, chunk: ArrayBuffer) {
  const r = runners.get(sid);
  if (!r?.live || r.live.closed) throw new Error("Keine aktive Aufnahme");
  r.live.send(chunk);
  r.lastAudioAt = Date.now();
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
    r.ended = true;
    void pump(r);
  });
}

// ---------------------------------------------------------------- Faktencheck-Warteschlange

interface CheckQueue {
  /** auto = von der Prüfstufe ausgelöst (nicht per Klick) */
  waiting: { sid: string; claimId: string; auto?: boolean }[];
  running: number;
  active: Set<string>;
}
const q: CheckQueue = (g.__checkQ ??= { waiting: [], running: 0, active: new Set() });
const checkJobs = (g.__checkJobs ??= new Map());
const busyClaim = (id: string) => q.active.has(id) || q.waiting.some((x) => x.claimId === id);
const PARALLEL = 3;

export function enqueueCheck(sid: string, claimId: string, markPending = true, auto = false) {
  if (busyClaim(claimId)) return;
  if (markPending) {
    const c = getSnapshot(sid)?.claims.find((x) => x.id === claimId);
    if (!c) return;
    emit(sid, { type: "set_check", claimId, verdict: "pending", confidence: null, reasoning: "", finding: "", sources: [], checkedAt: null });
  }
  q.waiting.push({ sid, claimId, auto });
  drain();
}

function drain() {
  while (q.running < PARALLEL && q.waiting.length) {
    const job = q.waiting.shift()!;
    q.running++;
    q.active.add(job.claimId);
    checkJobs.set(job.claimId, { sid: job.sid, startedAt: Date.now() });
    void runCheck(job.sid, job.claimId).finally(() => {
      q.running--;
      q.active.delete(job.claimId);
      checkJobs.delete(job.claimId);
      drain();
    });
  }
}

async function runCheck(sid: string, claimId: string) {
  const s = getSnapshot(sid);
  if (!s?.claims.some((c) => c.id === claimId)) return;
  try {
    const { result, cost } = await checkClaim(s, claimId, effectiveCheck(s.session).forceFast);
    addClaudeCost(sid, "Faktencheck", cost);
    emit(sid, { type: "set_check", claimId, ...result, checkedAt: new Date().toISOString() });
  } catch (e) {
    addClaudeCost(sid, "Faktencheck", (e as { cost?: Spend[] }).cost);
    const msg = friendlyError(e);
    console.error("[check]", claimId, e);
    emit(sid, { type: "set_check", claimId, verdict: "unchecked", confidence: null, reasoning: `Prüfung fehlgeschlagen: ${msg}`, finding: "", sources: [], checkedAt: null });
  }
}

/** Nach einem Server-Neustart hängen gebliebene Zustände aufräumen. */
export function recoverStale(sid: string) {
  if (runners.has(sid)) return;
  const s = getSnapshot(sid);
  if (!s || s.session.source === "demo") return;
  if (s.session.status === "running") meta(sid, { status: "error", progress: "Unterbrochen (Server wurde neu gestartet)." });
  for (const c of s.claims) if (c.verdict === "pending" && !busyClaim(c.id)) enqueueCheck(sid, c.id, false, true);
}

/** Live-Session abschließen – mit laufender Aufnahme wie „Stopp“, sonst sofort. */
export function endLive(sid: string) {
  const r = runners.get(sid);
  if (r) return stopLive(sid);
  meta(sid, { status: "done", progress: "" });
}

/** Laufende Verarbeitung abbrechen (vor dem Löschen). */
export function cancelSession(sid: string) {
  const r = runners.get(sid);
  if (r) {
    clearInterval(r.timer);
    r.live?.finish();
    runners.delete(sid);
  }
  q.waiting = q.waiting.filter((x) => x.sid !== sid);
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
    enqueueCheck(sid, c.id, true, true);
    n++;
  }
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

const researches: Map<string, { promise: Promise<void>; startedAt: number }> = ((g as { __research?: Map<string, { promise: Promise<void>; startedAt: number }> }).__research ??= new Map());

/** Recherchiert Kontext zur Folge (Webseite, Shownotes, Personen) – fließt in alle folgenden Gliederungen und Prüfungen ein. */
export function startResearch(sid: string, notes: string) {
  if (researches.has(sid)) return;
  meta(sid, { contextNotes: notes, contextStatus: "running" });
  const promise = (async () => {
    try {
      const s = getSnapshot(sid);
      if (!s) return;
      const { dossier, cost } = await researchContext(s, notes);
      addClaudeCost(sid, "Recherche", cost);
      meta(sid, { contextDossier: dossier, contextStatus: "done" });
    } catch (e) {
      addClaudeCost(sid, "Recherche", (e as { cost?: Spend[] }).cost);
      console.error("[research]", sid, e);
      emit(sid, { type: "session_meta", patch: { contextStatus: "error" }, error: `Recherche fehlgeschlagen: ${friendlyError(e)}` });
    } finally {
      researches.delete(sid);
    }
  })();
  researches.set(sid, { promise, startedAt: Date.now() });
}

export function researchActivity() {
  const now = Date.now();
  return [...researches.entries()].map(([sid, r]) => ({ sid, title: getSnapshot(sid)?.session.title ?? "?", runningFor: Math.round((now - r.startedAt) / 1000) }));
}
