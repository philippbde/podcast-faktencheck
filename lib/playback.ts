import type { Segment, Snapshot } from "./types";

/** Keine zukünftigen Abschnitte oder Fakten zeigen, auch nach einem Rücksprung. */
export function playbackAt(s: Snapshot, time: number) {
  const segment = s.segments
    .filter((x) => x.start <= time && time < x.end)
    .sort((a, b) => b.start - a.start)[0];
  const claims = s.claims
    .filter((c) => c.start <= time && c.verdict !== "not_checkable")
    .sort((a, b) => b.start - a.start || a.position - b.position);
  return { segment, claims };
}

/**
 * Was von einem Abschnitt bis `time` gesagt wurde – Wort für Wort nach den Deepgram-Zeiten,
 * sonst gleichmäßig über die Dauer verteilt. Ganzer Text, sobald der Abschnitt vorbei ist.
 */
export function spokenText(seg: Pick<Segment, "text" | "start" | "end" | "words">, time: number) {
  if (time >= seg.end) return seg.text;
  const words = seg.text.split(" ");
  const at = (i: number) => (seg.words?.length === words.length ? seg.words[i] : seg.start + ((seg.end - seg.start) * i) / words.length);
  let n = 0;
  while (n < words.length && at(n) <= time) n++;
  return n >= words.length ? seg.text : words.slice(0, Math.max(1, n)).join(" ");
}
