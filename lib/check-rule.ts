import type { Claim } from "./types";

/** Einfache Regel ohne KI: Welche Aussagen sind eher fehlerhaft? Höher = zweifelhafter.
 * Gewichte per logistischer Regression an 749 geprüften Aussagen (docs/sanierungsplan.md). */
const ABSOLUTE = /(?<!\p{L})(alle[rnms]?|immer|nie|niemand|kein(e|er|en|em)?|nur|einzige[rnms]?|erste[rnms]?|größte[rnms]?|höchste[rnms]?|meiste[nr]?|jede[rnms]?|weltweit)(?!\p{L})/iu;
const RELATION = /(?<!\p{L})(mehr als|weniger als|doppelt|dreifach|verdoppel\p{L}*|halbier\p{L}*|weil|deshalb|dadurch|führt|sorgt|aufgrund|wegen|verursach\p{L}*|höher|niedriger|gestiegen|gesunken)(?!\p{L})/iu;

export function ruleScore(c: Pick<Claim, "type" | "text">): number {
  return (c.type === "legal" || c.type === "scientific" ? 0.56 : c.type === "statistic" ? 0.33 : 0)
    + (ABSOLUTE.test(c.text) ? 0.48 : 0)
    + (RELATION.test(c.text) ? 0.36 : 0)
    + Math.min(1.1, (c.text.length / 100) * 0.55);
}

/** Regel plus Wichtigkeit, ab diesen Summen so viele Aussagen wie früher allein nach Wichtigkeit ab 0,75 bzw. 0,6 (1.197 Aussagen). */
const HIGH = 2.128, MID = 1.583, MAX = 3.5;

/** Wert für die automatische Prüfung (0–1), passend zu den Schwellen „Wichtiges“ (0,75) und „Erweitert“ (0,6). */
export function checkValue(c: Pick<Claim, "type" | "text" | "checkworthiness">): number {
  const x = ruleScore(c) + Math.max(0, Math.min(1, c.checkworthiness));
  if (x >= HIGH) return Math.min(1, 0.75 + ((x - HIGH) / (MAX - HIGH)) * 0.25);
  if (x >= MID) return Math.min(0.7499, 0.6 + ((x - MID) / (HIGH - MID)) * 0.15);
  return Math.min(0.5999, (x / MID) * 0.6);
}
