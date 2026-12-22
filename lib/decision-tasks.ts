import { actedOn, ask, countOf, decisionModes, modeOf, record, sampledSlot, selectionSamples, type Asked } from "./decide";
import { calibrate, THRESHOLDS } from "./decisions";
import { assessmentRequest, candidatePairs, coverageRequest, EARLIER_FROM, outlineRequest, selectionRequest, selectionScore, shiftInput, shiftRequest, verdictRequest, yes } from "./decision-questions";
import { checkValue, ruleScore } from "./check-rule";
import { runControlIfDue } from "./decision-control";
import { currentThread, newId } from "./tree";
import type { Review } from "./claude";
import type { Claim, Source, Snapshot, TopicAssessment } from "./types";

/**
 * Die Aufgaben der Decisions API, so wie die Pipeline sie braucht. „Beobachten“ fragt im Hintergrund und ändert
 * nichts, „Aktiv“ wartet höchstens drei Sekunden. Ohne Antwort gilt immer der bisherige Ablauf.
 */

type Fresh = Pick<Claim, "text" | "quote" | "type" | "checkworthiness" | "aside">;
const checkable = (c: Pick<Claim, "type">) => c.type !== "opinion" && c.type !== "forecast";
const wording = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Zwei Fragen und bis zu drei Paare je Aussage: bleibt unter 400 Fragen. */
const MAX_CLAIMS = 80;

export interface Selection<T> {
  /** Vorab vergebene IDs, damit die Antworten schon vor dem Speichern zuordenbar sind */
  ids: Map<T, string>;
  /** Nur bei „Aktiv“: Wert der Prüfauswahl je Aussage-ID */
  scores: Map<string, number>;
  /** Werte unabhängig vom Zustand, sobald sie da sind (für die Stichprobe) */
  done: Promise<Map<string, number>>;
}

/** Prüfauswahl und Gemeinsam prüfen, eine Anfrage je Analysefenster. undefined = beide Aufgaben sind aus. */
export async function selectClaims<T extends Fresh>(sid: string, s: Snapshot, claims: T[], threshold: number): Promise<Selection<T> | undefined> {
  const { selection, together } = decisionModes();
  if (selection === "off" && together === "off") return;
  const known = new Set(s.claims.map(c => wording(c.text)));
  const open: T[] = [];
  for (const c of claims) {
    const key = wording(c.text);
    if (!key || c.aside || !checkable(c) || known.has(key)) continue;
    known.add(key);
    if (open.length < MAX_CLAIMS) open.push(c);
  }
  const ids = new Map(claims.map(c => [c, newId("c")]));
  const earlierClaims = s.claims.filter(c => !c.aside && checkable(c));
  const { earlier, pairs } = together === "off" ? { earlier: [], pairs: [] } : candidatePairs(open, earlierClaims);
  const request = selectionRequest({ context: [s.session.profile, s.session.focus].filter(Boolean).join(" Schwerpunkt: "), claims: open, earlier, pairs }, { select: selection !== "off" });

  function read(asked: Asked | undefined): Map<string, number> {
    const scores = new Map<string, number>();
    if (!asked) return scores;
    const samples = selection === "off" ? [] : selectionSamples();
    const base = { callId: asked.callId };
    if (selection !== "off") record(sid, open.flatMap((c, i) => {
      const risk = yes(asked.answers, `risiko_${i + 1}`), core = yes(asked.answers, `kern_${i + 1}`);
      if (risk === undefined || core === undefined) return [];
      const claimId = ids.get(c)!, raw = selectionScore(risk, core), worth = c.checkworthiness;
      const score = calibrate(raw, samples);
      if (score !== undefined) scores.set(claimId, score);
      return [{ ...base, task: "selection" as const, claimId, probability: raw, threshold, mode: selection, usd: asked.usd * 2,
        would: score !== undefined && (score >= threshold) !== (checkValue(c) >= threshold), detail: { risk, core, worth, score, rule: ruleScore(c) } }];
    }));
    record(sid, pairs.flatMap(([a, b]) => {
      const probability = yes(asked.answers, `gemeinsam_${a}_${b}`);
      if (probability === undefined) return [];
      return [{ ...base, task: "together" as const, claimId: ids.get(open[a - 1]), otherId: b >= EARLIER_FROM ? earlier[b - EARLIER_FROM].id : ids.get(open[b - 1]),
        probability, threshold: THRESHOLDS.together, mode: together, usd: asked.usd, would: probability >= THRESHOLDS.together }];
    }));
    return scores;
  }

  const asked = [...(selection !== "off" ? ["selection" as const] : []), ...(pairs.length ? ["together" as const] : [])];
  const done = ask(sid, asked, request, { claimIds: open.map(c => ids.get(c)!) }).then(read).catch(e => {
    console.warn("[decisions] Prüfauswahl übersprungen", e);
    return new Map<string, number>();
  });
  void done.then(runControlIfDue).catch(() => {});
  const waits = selection === "on" || (together === "on" && pairs.length > 0);
  const scores = waits ? await done : new Map<string, number>();
  return { ids, scores: selection === "on" ? scores : new Map(), done };
}

/** Wert, nach dem automatisch geprüft wird: bei aktiver Prüfauswahl deren Antwort, sonst Regel und Wichtigkeit (`checkValue`). */
export function worthOf(): (c: Pick<Claim, "type" | "text" | "checkScore" | "checkworthiness">) => number {
  const active = modeOf("selection") === "on";
  return c => (active ? c.checkScore : undefined) ?? checkValue(c);
}

const SLOT = 1800;
function hash(text: string) {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  return h;
}
/** Stichprobe: je halbe Stunde die erste sonst ausgelassene Aussage nach einem zufälligen Zeitpunkt. */
export function drawSample(sid: string, skipped: Pick<Claim, "id" | "start">[]): string | undefined {
  const mode = modeOf("selection");
  if (mode === "off") return;
  for (const c of [...skipped].sort((a, b) => a.start - b.start)) {
    const slot = Math.floor(c.start / SLOT);
    if (c.start < slot * SLOT + hash(`${sid}:${slot}`) % 1500 || sampledSlot(sid, slot)) continue;
    record(sid, [{ task: "sample", claimId: c.id, mode, would: true, detail: { slot } }]);
    return c.id;
  }
}

const CRITICAL = ["partly", "misleading", "false"];
/** Zweitmeinung zu einem kritischen Urteil. true = einmal gründlicher nachprüfen. */
export async function doubtful(sid: string, c: Claim, mayRecheck: boolean): Promise<boolean> {
  const mode = modeOf("verdict");
  if (mode === "off" || (mode === "on" && !mayRecheck) || !CRITICAL.includes(c.verdict) || !c.sources.some(x => x.snippet?.trim()) || actedOn(sid, "verdict", c.id)) return false;
  const asked = await ask(sid, ["verdict"], verdictRequest(c), { claimIds: [c.id] });
  const probability = asked && yes(asked.answers, "gestuetzt");
  if (probability === undefined) return false;
  const would = probability < THRESHOLDS.verdict;
  record(sid, [{ task: "verdict", claimId: c.id, probability, threshold: THRESHOLDS.verdict, mode, would, usd: asked!.usd, callId: asked!.callId, detail: { verdict: c.verdict } }]);
  return mode === "on" && would;
}

/** Quellenabdeckung. true = alle Aussagen lassen sich allein mit den Auszügen prüfen. */
export async function covered(sid: string, cases: { id: string; text: string; excerpts: Pick<Source, "title" | "snippet">[] }[]): Promise<boolean> {
  const mode = modeOf("coverage");
  if (mode === "off") return false;
  const answer = ask(sid, ["coverage"], coverageRequest(cases), { claimIds: cases.map(c => c.id) }).then(asked => {
    if (!asked) return false;
    const values = cases.map((_, i) => yes(asked.answers, `reicht_${i + 1}`));
    const all = values.every(v => v !== undefined && v >= THRESHOLDS.coverage);
    record(sid, cases.flatMap((c, i) => values[i] === undefined ? [] : [{ task: "coverage" as const, claimId: c.id, probability: values[i],
      threshold: THRESHOLDS.coverage, mode, would: all, usd: asked.usd, callId: asked.callId }]));
    return all;
  }).catch(() => false);
  return mode === "on" && await answer;
}

/** Die ersten Prüfungen ohne Websuche laufen zur Kontrolle ein zweites Mal mit Websuche. */
const CONTROLS = 10;
export const needsControl = () => countOf("control") < CONTROLS;
export function recordControl(sid: string, claimId: string, before: string, after: string) {
  record(sid, [{ task: "control", claimId, mode: "on", would: before !== after, detail: { before, after } }]);
}

/** Einordnung bei Bedarf. false = These und Beleglage bleiben gleich, keine neue Fassung nötig. */
export async function needsAssessment(sid: string, previous: TopicAssessment, members: Claim[]): Promise<boolean> {
  const mode = modeOf("assessment");
  if (mode === "off") return true;
  const answer = ask(sid, ["assessment"], assessmentRequest(previous, members), { topicId: previous.ownerId, researchGroup: previous.researchGroup }).then(asked => {
    const thesis = asked && yes(asked.answers, "these"), support = asked && yes(asked.answers, "beleglage");
    if (!asked || thesis === undefined || support === undefined) return true;
    const probability = Math.max(thesis, support);
    const needed = probability >= THRESHOLDS.assessment;
    record(sid, [{ task: "assessment", probability, threshold: THRESHOLDS.assessment, mode, would: !needed, usd: asked.usd * 2, callId: asked.callId,
      detail: { target: `${previous.ownerId}|${previous.researchGroup ?? ""}`, thesis, support } }]);
    return needed;
  }).catch(() => true);
  return mode !== "on" || await answer;
}

// ---------------------------------------------------------------- Themensprung

type Text = { id: string; text: string };
export interface Shift {
  /** Nur bei „Aktiv“ und eindeutiger Antwort */
  hint?: "new" | "same";
  /** Nach der Gliederung: War ihre Entscheidung dieselbe? */
  settle(after: Snapshot): void;
}
const hintOf = (p: number) => p >= THRESHOLDS.shift ? "new" as const : p <= 1 - THRESHOLDS.shift ? "same" as const : undefined;
const threadKey = (aspectId: string | undefined, group: string | null | undefined) => JSON.stringify([aspectId, group || null]);

/** Hat die Gliederung das Thema gewechselt? Neue Aussagen in einem anderen Gesprächsstrang oder ein neuer laufender Strang. */
export function switched(before: Snapshot, after: Snapshot): boolean {
  const was = currentThread(before), is = currentThread(after);
  const key = threadKey(was?.aspect.id, was?.group);
  const known = new Set(before.claims.map(c => c.id));
  return after.claims.some(c => !known.has(c.id) && !c.byUser && threadKey(c.aspectId, c.researchGroup) !== key) || threadKey(is?.aspect.id, is?.group) !== key;
}

/** Vor der Gliederung eines Live-Fensters. undefined = keine Frage gestellt. */
export async function topicShift(sid: string, s: Snapshot, before: Text[], segs: Text[]): Promise<Shift | undefined> {
  const mode = modeOf("shift");
  // Vorab transkribierte Folgen gliedert die App in Vier-Minuten-Stücken, darin wechselt das Thema ohnehin meist.
  if (mode === "off" || s.session.mode === "complete" || !segs.length) return;
  const input = shiftInput(s, before, segs);
  if (!input) return;
  const answer = ask(sid, ["shift"], shiftRequest(input)).then(asked => {
    const probability = asked && yes(asked.answers, "themensprung");
    return probability === undefined ? undefined : { probability, usd: asked!.usd, callId: asked!.callId };
  });
  const first = mode === "on" ? await answer : undefined;
  return {
    hint: first && hintOf(first.probability),
    settle(after) {
      const jumped = switched(s, after);
      void answer.then(a => {
        if (!a) return;
        const hint = hintOf(a.probability);
        record(sid, [{ ...a, task: "shift", threshold: THRESHOLDS.shift, mode, would: !!hint && (hint === "new") !== jumped, detail: { hint, jumped, from: segs[0].id, to: segs[segs.length - 1].id } }]);
      }).catch(e => console.warn("[decisions] Themensprung nicht protokolliert", e));
    },
  };
}

// ---------------------------------------------------------------- Gliederungsprüfung bei Bedarf

/** Was eine Gliederungsprüfung wirklich ändert. Titel und Zusammenfassungen zählen nicht. */
export function outlineChanges(s: Snapshot, found: Pick<Review, "claims" | "move_claims" | "merge_claims" | "move_aspects" | "merge_topics" | "weights">): number {
  const claims = new Map(s.claims.map(c => [c.id, c]));
  const moved = found.move_claims.filter(m => {
    const c = claims.get(m.claim);
    return c && threadKey(c.aspectId, c.researchGroup) !== threadKey(m.aspect, m.research_group);
  });
  const weighed = found.weights.filter(w => claims.has(w.claim) && !!claims.get(w.claim)!.aside !== w.aside);
  return found.claims.length + moved.length + found.merge_claims.length + found.move_aspects.length + found.merge_topics.length + weighed.length;
}

export interface OutlineCheck { skip: boolean; /** Nach der trotzdem gelaufenen Prüfung: Zahl ihrer Änderungen */ settle(changes: number): void }

/** Vor einer regelmäßigen Gliederungsprüfung. `maySkip` = false: Sie läuft auf jeden Fall. */
export async function outlineCheck(sid: string, s: Snapshot, segs: Text[], maySkip: boolean): Promise<OutlineCheck | undefined> {
  const mode = modeOf("outline");
  // Ohne Gesprächsstil muss die Prüfung laufen, sie bestimmt ihn.
  if (mode === "off" || !s.session.profile || (mode === "on" && !maySkip)) return;
  const answer = ask(sid, ["outline"], outlineRequest(s, segs)).then(asked => {
    const rebuild = asked && yes(asked.answers, "umbau"), missing = asked && yes(asked.answers, "nachtrag");
    if (rebuild === undefined || missing === undefined) return;
    const probability = Math.max(rebuild, missing);
    return { probability, usd: asked!.usd * 2, callId: asked!.callId, would: probability < THRESHOLDS.outline, parts: { rebuild, missing } };
  });
  const log = (changes?: number) => void answer.then(a => {
    if (!a) return;
    const { parts, ...row } = a;
    record(sid, [{ ...row, task: "outline", threshold: THRESHOLDS.outline, mode, detail: { ...parts, changes } }]);
  }).catch(e => console.warn("[decisions] Gliederungsprüfung nicht protokolliert", e));
  const skip = mode === "on" && !!(await answer)?.would;
  if (skip) log();
  return { skip, settle: log };
}
