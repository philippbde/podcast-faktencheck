import type { RawSegment } from "./deepgram";
import type { Segment } from "./types";

const PROVISIONAL_SECONDS = 45;
export const ALIGNMENT_SECONDS = 45;
const ANCHOR_WORDS = 6;
const ANCHORS = 3;
const TIME_TOLERANCE = 2;

const tokens = (text: string) => text.trim().split(/\s+/);
const normalize = (word: string) => word.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const sentenceEnd = /[.!?…]["'»“”)]*$/;

function flatten<T extends { text: string; words?: number[]; start: number }>(segments: T[]) {
  return segments.flatMap((segment) => {
    const words = tokens(segment.text);
    return words.map((word, index) => ({
      segment, index, word: normalize(word),
      at: segment.words?.[index] ?? (index === 0 ? segment.start : undefined),
      sentenceEnd: sentenceEnd.test(word),
    }));
  });
}

/** Drei aufeinanderfolgende Wortgruppen mit konsistentem Zeitversatz und genau einem Treffer. */
export function alignLive(previous: Segment[], incoming: RawSegment[], final: boolean) {
  const old = flatten(previous);
  const next = flatten(incoming);
  const minimum = ANCHORS * ANCHOR_WORDS;
  if (next.length < minimum) return;
  const anchors = Array.from({ length: ANCHORS }, (_, i) =>
    next.slice(i * ANCHOR_WORDS, (i + 1) * ANCHOR_WORDS).map((w) => w.word).join(" "),
  );
  if (new Set(anchors).size !== ANCHORS || new Set(next.slice(0, minimum).map((w) => w.word)).size < 10) return;
  const hits: { start: number; count: number; offset: number }[] = [];
  for (let start = 0; start + minimum <= old.length; start++) {
    const at = old[start].at;
    const first = next[0].at;
    if (at === undefined || first === undefined) continue;
    const offset = at - first;
    let count = 0;
    const anchored = new Set<number>();
    for (; count < next.length && start + count < old.length; count++) {
      const a = old[start + count];
      const b = next[count];
      if (!a.word || a.word !== b.word) break;
      if (a.at !== undefined && b.at !== undefined) {
        if (Math.abs(a.at - b.at - offset) > TIME_TOLERANCE) break;
        if (count < minimum) anchored.add(Math.floor(count / ANCHOR_WORDS));
      }
    }
    if (count < minimum || anchored.size !== ANCHORS) continue;
    hits.push({ start, count, offset });
    if (hits.length > 1) return;
  }

  const hit = hits[0];
  if (!hit) return;
  const { start, count, offset } = hit;
  const reachedEnd = start + count === old.length;
  // Eine Abschrift, die vor dem bisherigen Ende auseinanderläuft, ist kein sicherer Anschluss.
  if (!reachedEnd && count !== next.length) return;
  if (!reachedEnd && !final) return "waiting" as const;

  const sentences: { segment: Segment; from: number; through: number; speaker: number }[] = [];
  for (let i = 0; i < count;) {
    const first = old[start + i];
    const from = i;
    while (i < count && old[start + i].segment === first.segment) {
      if (old[start + i++].sentenceEnd) break;
    }
    const last = old[start + i - 1];
    const speaker = next[from].segment.speaker;
    const atBoundary = first.index === 0 || old[start + from - 1]?.sentenceEnd;
    const complete = last.sentenceEnd || last.index === tokens(last.segment.text).length - 1;
    if (!atBoundary || !complete || i - from < 3 || speaker < 0 ||
        next.slice(from, i).some((word) => word.segment.speaker !== speaker)) continue;
    sentences.push({ segment: first.segment, from: first.index, through: last.index + 1, speaker });
  }

  const votes = new Map<number, Map<string, Set<string>>>();
  const bySegment = Map.groupBy(sentences, (sentence) => sentence.segment);
  const mixed = new Set<Segment>();
  for (const [segment, group] of bySegment) {
    if (segment.start < PROVISIONAL_SECONDS && new Set(group.map((sentence) => sentence.speaker)).size > 1) {
      mixed.add(segment);
      continue;
    }
    for (const { speaker, from, through } of group) {
      const counts = votes.get(speaker) ?? new Map<string, Set<string>>();
      const passages = counts.get(segment.speakerId) ?? new Set<string>();
      passages.add(tokens(segment.text).slice(from, through).map(normalize).join(" "));
      counts.set(segment.speakerId, passages);
      votes.set(speaker, counts);
    }
  }

  const mapped = new Map<number, string>();
  for (const [speaker, counts] of votes) {
    if (counts.size !== 1) continue;
    const [target, tally] = [...counts][0];
    if (tally.size >= 2 && !target.endsWith("_sp-1")) mapped.set(speaker, target);
  }
  // Zwei neue Stimmen mit derselben alten Zuordnung sind ein widersprüchlicher Befund.
  const byTarget = Map.groupBy(mapped, ([, target]) => target);
  for (const pairs of byTarget.values()) {
    if (pairs.length > 1) for (const [speaker] of pairs) mapped.delete(speaker);
  }

  const corrections = sentences.flatMap(({ segment, from, through, speaker }) => {
    if (segment.manualSpeakerId || !segment.words || segment.words.length !== tokens(segment.text).length ||
        segment.words[from] >= PROVISIONAL_SECONDS) return [];
    const others = bySegment.get(segment) ?? [];
    const originalConfirmed = others.some((sentence) => sentence.speaker !== speaker &&
      mapped.get(sentence.speaker) === segment.speakerId);
    // Ein gemischter Absatz kann eine weitere Stimme belegen, auch wenn deren Name offenbleibt.
    const distinct = mixed.has(segment) && originalConfirmed && !votes.has(speaker) &&
      others.filter((sentence) => sentence.speaker === speaker).length >= 2;
    const target = mapped.get(speaker) ?? (distinct ? speaker : undefined);
    if (target === undefined || target === segment.speakerId) return [];
    return [{ segment, from, through, target }];
  });
  return { offset, overlapWords: count, mapped, corrections };
}

export function trimOverlap(segments: RawSegment[], count: number): RawSegment[] {
  return segments.flatMap((segment) => {
    const parts = tokens(segment.text);
    const skip = Math.min(count, parts.length);
    count -= skip;
    if (skip === parts.length) return [];
    if (!skip) return [segment];
    return [{ ...segment, start: segment.words![skip], text: parts.slice(skip).join(" "), words: segment.words!.slice(skip) }];
  });
}
