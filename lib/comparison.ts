import { z } from "zod";
import { GEMINI, HAIKU, LUNA, models, OPUS, SONNET, SONNET_NEW } from "./models";

export const candidates = {
  [HAIKU]: models[HAIKU] + " · Abo",
  [SONNET]: models[SONNET] + " · Abo",
  [SONNET_NEW]: models[SONNET_NEW] + " · Abo",
  [OPUS]: models[OPUS] + " · Abo",
  [LUNA]: "OpenAI Decisions · Luna",
  [GEMINI]: models[GEMINI],
  ollama: models.ollama,
};
export type Candidate = keyof typeof candidates;
export const candidate = z.enum(Object.keys(candidates) as Candidate[]);
export const shadowSchema = z.strictObject({
  model: candidate, percent: z.number().int().min(1).max(100), limit: z.number().int().min(1).max(50),
  enabled: z.literal(true),
});
export type Shadow = z.infer<typeof shadowSchema>;
export const cases: [string, string, boolean][] = [
  ["2024 betrug der Umsatz 2 Millionen Euro.", "Der Umsatz lag 2024 bei 2.000.000 Euro.", true],
  ["2024 betrug der Umsatz 2 Millionen Euro.", "Der Gewinn lag 2024 bei 2 Millionen Euro.", false],
  ["Die Quote stieg um 2 Prozent.", "Die Quote stieg um 2 Prozentpunkte.", false],
  ["Berlin ist Deutschlands Hauptstadt.", "Die Hauptstadt Deutschlands ist Berlin.", true],
  ["Im Mai sank die Inflation.", "Im April sank die Inflation.", false],
  ["Die Hälfte der Gäste fuhr Bahn.", "50 Prozent der Gäste reisten mit der Bahn.", true],
];
