import type { Snapshot } from "./types";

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
