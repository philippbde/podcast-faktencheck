import type { Claim } from "./types";

/** Einfache Regel ohne KI: Welche Aussagen lohnen eine Prüfung? Höher = zuerst. Vergleich und Rückfall für die Prüfauswahl.
 * Gewichte per logistischer Regression an 749 geprüften Aussagen (docs/sanierungsplan.md). */
const ABSOLUTE = /(?<!\p{L})(alle[rnms]?|immer|nie|niemand|kein(e|er|en|em)?|nur|einzige[rnms]?|erste[rnms]?|größte[rnms]?|höchste[rnms]?|meiste[nr]?|jede[rnms]?|weltweit)(?!\p{L})/iu;
const RELATION = /(?<!\p{L})(mehr als|weniger als|doppelt|dreifach|verdoppel\p{L}*|halbier\p{L}*|weil|deshalb|dadurch|führt|sorgt|aufgrund|wegen|verursach\p{L}*|höher|niedriger|gestiegen|gesunken)(?!\p{L})/iu;

export function ruleScore(c: Pick<Claim, "type" | "text">): number {
  return (c.type === "legal" || c.type === "scientific" ? 0.56 : c.type === "statistic" ? 0.33 : 0)
    + (ABSOLUTE.test(c.text) ? 0.48 : 0)
    + (RELATION.test(c.text) ? 0.36 : 0)
    + Math.min(1.1, (c.text.length / 100) * 0.55);
}
