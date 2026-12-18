import { z } from "zod";

export const candidates = {
  "claude-haiku-5-5": "Haiku 5.5 · Abo",
  "claude-sonnet-5-5": "Sonnet 5.5 · Abo",
  "claude-opus-5-5": "Opus 5.5 · Abo",
  "gpt-4.1-mini": "OpenAI · GPT-4.1 mini",
  "gpt-6-luna": "OpenAI Decisions · Luna",
  "gemini-3.1-flash-lite": "Google · Gemini Flash-Lite",
  ollama: "Ollama · lokal",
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
