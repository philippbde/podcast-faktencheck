/** Prüfstufen und Kostenbremse-Regel – gemeinsam für Server (pipeline) und Oberfläche. */
export const CHECK_LEVELS = [
  { t: 1.01, label: "Manuell", hint: "nur auf deinen Auftrag", cost: "0 $", perHour: [0, 0] },
  { t: 0.75, label: "Wichtiges", hint: "zentrale Aussagen", cost: "ca. 0,50 $/Std.", perHour: [0.4, 0.6] },
  { t: 0.6, label: "Erweitert", hint: "weitere relevante Aussagen", cost: "ca. 3–6 $/Std.", perHour: [3, 6] },
  { t: 0, label: "Alles Prüfbare", hint: "alle prüfbaren Aussagen außer denen unter „Weitere Aussagen“", cost: "ca. 10–15 $/Std.", perHour: [10, 15] },
] as const;

/** Bei aktiver Prüfauswahl (Decisions) zählt neben der Wichtigkeit, wie zweifelhaft eine Aussage ist. */
export const levelHint = (level: { t: number; hint: string }, selectionActive: boolean) =>
  selectionActive && level.t === 0.75 ? "zentrale und zweifelhafte Aussagen" : level.hint;

export const levelOf = (t: number) => CHECK_LEVELS.reduce((best, l) => (Math.abs(l.t - t) < Math.abs(best.t - t) ? l : best), CHECK_LEVELS[1]);

/** Prüfstufe eine Stufe sparsamer – aber nie unter „Wichtiges“ (0,75). */
export function stricter(t: number) {
  if (t >= 0.75) return t;
  if (t >= 0.6) return 0.75;
  return 0.6;
}

const usd = (n: number) => n.toLocaleString("de-DE", { minimumFractionDigits: n < 1 ? 2 : 0, maximumFractionDigits: 2 });

/** Grobe Spanne der Prüfkosten für eine Folge (ohne Transkription und Gliederung). */
export function estimateCheckCost(minutes: number, t: number): string {
  const [lo, hi] = levelOf(t).perHour as readonly number[];
  if (hi === 0) return "0 $";
  const a = (lo * minutes) / 60;
  const b = (hi * minutes) / 60;
  return lo === hi || usd(a) === usd(b) ? `ca. ${usd(b)} $` : `ca. ${usd(a)}–${usd(b)} $`;
}

/** Laufzeit aus dem Feed („3600“, „59:30“ oder „1:02:10“) in Minuten. */
export function durationMinutes(d: string | null): number | null {
  if (!d) return null;
  if (/^\d+$/.test(d)) return Math.round(+d / 60);
  const p = d.split(":").map(Number);
  if (p.some(Number.isNaN)) return null;
  return p.length === 3 ? p[0] * 60 + p[1] : p[0];
}
