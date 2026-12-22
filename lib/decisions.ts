import { z } from "zod";

/** Aufgaben der Decisions API. Sie steuert nur Auswahl und Aufwand, nie Urteile oder Texte.
 * `measured`/`passed`: Ergebnis des Messlaufs vom 22.12.2026 (docs/sanierungsplan.md), null = noch nicht gemessen. */
export const tasks = {
  selection: { title: "Prüfauswahl", description: "Zweifelhafte und zentrale Aussagen kommen zuerst dran.", effect: "wären in anderer Auswahl gelandet",
    measured: "Findet Problemfälle nicht besser als der Zufall, eine einfache Regel ohne KI schneidet besser ab", passed: false },
  verdict: { title: "Zweitmeinung", description: "Stützen die Belegstellen ein kritisches Urteil nicht, wird einmal gründlicher nachgeprüft.", effect: "wären erneut geprüft worden",
    measured: "68 % der falschen Urteile erkannt, 8 % Fehlalarm. Ziel: 80 % und höchstens 10 %", passed: false },
  coverage: { title: "Quellenabdeckung", description: "Reichen vorhandene Auszüge, läuft die Prüfung ohne neue Websuche.", effect: "hätten keine Websuche gebraucht",
    measured: "Nichts fälschlich durchgelassen, aber nur 14 von 24 klaren Fällen erkannt. Ziel: 16", passed: false },
  assessment: { title: "Einordnung bei Bedarf", description: "Eine Einordnung wird nur neu geschrieben, wenn sich These oder Beleglage ändern.", effect: "Fassungen wären entfallen",
    measured: "Zu wenige Fälle zum Messen, zuerst beobachten", passed: null },
  together: { title: "Gemeinsam prüfen", description: "Aussagen zum selben Sachverhalt teilen sich eine Recherche.", effect: "Paare wären zusammen geprüft worden",
    measured: "63 % der erkannten Paare stimmten. Ziel: 95 %", passed: false },
  shift: { title: "Themensprung", description: "Die Gliederung bekommt den Hinweis, ob das laufende Thema weitergeht oder ein neues beginnt. Entscheiden muss sie selbst.", effect: "Abschnitte, in denen die Gliederung anders entschied als der Hinweis",
    measured: "Hinweis „neues Thema“ zu 80 % richtig, „läuft weiter“ nur zu 51 %. Ziel: je 85 %", passed: false },
  outline: { title: "Gliederungsprüfung bei Bedarf", description: "Ist nichts umzubauen oder nachzutragen, entfällt eine regelmäßige Prüfung. Nie zwei nacheinander, und zum Schluss wird immer geprüft.", effect: "Gliederungsprüfungen wären entfallen",
    measured: null, passed: null },
} as const;
export type Task = keyof typeof tasks;
export const taskIds = Object.keys(tasks) as Task[];

/** Aus · Beobachten (fragt mit, ändert nichts) · Aktiv */
export const modes = ["off", "observe", "on"] as const;
export type DecisionMode = (typeof modes)[number];

export const decisionSchema = z.strictObject(Object.fromEntries(taskIds.map(id => [id, z.enum(modes).default("off")])) as
  Record<Task, z.ZodDefault<z.ZodEnum<{ off: "off"; observe: "observe"; on: "on" }>>>);
export type DecisionConfig = z.infer<typeof decisionSchema>;
export const defaults: DecisionConfig = decisionSchema.parse({});

export function readDecisionConfig(value: unknown): DecisionConfig {
  const parsed = decisionSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : defaults;
}

/** Vorläufige Schwellen. Im Messlauf vom 22.12.2026 erreichte keine der fünf gemessenen Aufgaben ihr Ziel. */
export const THRESHOLDS = {
  /** Unter dieser Wahrscheinlichkeit gilt ein Urteil als nicht gestützt. */
  verdict: 0.4,
  /** Ab hier genügen vorhandene Auszüge. */
  coverage: 0.9,
  /** Ab hier hat sich These oder Beleglage geändert. */
  assessment: 0.3,
  /** Ab hier gelten zwei Aussagen als derselbe Sachverhalt. */
  together: 0.8,
  /** Ab hier gilt ein Themensprung als wahrscheinlich, unter dem Gegenwert (0,2) eine Fortsetzung. Dazwischen kein Hinweis. */
  shift: 0.8,
  /** Ab hier gibt es an der Gliederung etwas zu tun. */
  outline: 0.3,
};

/** Kosten aller Decisions-Anfragen je Kalendertag ($). */
export const DAILY_LIMIT_USD = 0.25;

/**
 * Rechnet den Rohwert der Prüfauswahl auf die Skala der Relevanz um, sodass bei „Wichtiges“ (0,75) und „Erweitert“ (0,6)
 * gleich viele Aussagen über der Schwelle liegen wie bisher. Ohne genügend Vergleichswerte undefined.
 */
export function calibrate(raw: number, samples: { raw: number; worth: number }[], min = 50): number | undefined {
  if (samples.length < min) return;
  const sorted = samples.map(x => x.raw).sort((a, b) => b - a);
  /** Kleinster Rohwert, der noch zu den besten `share` gehört. */
  const cut = (limit: number) => {
    const count = samples.filter(x => x.worth >= limit).length;
    return count ? sorted[count - 1] : Infinity;
  };
  const high = cut(0.75), mid = cut(0.6);
  const between = (x: number, a: number, b: number, from: number, to: number) => b > a ? from + ((x - a) / (b - a)) * (to - from) : from;
  if (raw >= high) return between(raw, high, 1, 0.75, 1);
  if (raw >= mid) return Math.min(0.7499, between(raw, mid, Math.min(high, 1), 0.6, 0.75));
  return Math.min(0.5999, between(raw, 0, Math.min(mid, 1), 0, 0.6));
}
