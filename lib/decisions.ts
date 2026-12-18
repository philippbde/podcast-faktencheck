import { z } from "zod";

export const tasks = {
  recheck: ["Neuprüfung", "Ändert die neue Formulierung den Inhalt einer geprüften Aussage?"],
  evidence: ["Quellenabdeckung", "Belegen oder widerlegen vorhandene Auszüge die gesamte Aussage?"],
  duplicates: ["Dubletten", "Wurde dieselbe Behauptung bereits erfasst?"],
  research: ["Gemeinsame Recherche", "Lassen sich mehrere Aussagen mit denselben Quellen prüfen?"],
  type: ["Art der Aussage", "Handelt es sich um einen Fakt, eine Meinung oder eine Prognose?"],
  priority: ["Prüfwürdigkeit", "Wie wichtig ist die Aussage für den Faktencheck?"],
  focus: ["Gewichtung", "Ist die Aussage für den Hörerfokus zentral oder nur Beiwerk?"],
  topic: ["Themenzuordnung", "Zu welchem bestehenden Unterthema passt die Aussage?"],
  review: ["Gliederungsprüfung", "Braucht dieser Abschnitt eine Korrektur?"],
  speaker: ["Sprecherzuordnung", "Passt die Stimme anhand des Gesprächskontexts zu einem bekannten Sprecher?"],
  episode: ["Folgenerkennung", "Stimmen die gefundene Folge und das Transkript überein?"],
  assessment: ["Einordnung", "Reichen die geprüften Aussagen für eine Einordnung des Themas?"],
  verdict: ["Zweitmeinung", "Stützen die Belege das vorgeschlagene Urteil?"],
} as const;

export const models = {
  haiku: "Anthropic · Claude Haiku",
  sonnet: "Anthropic · Claude Sonnet",
  luna: "OpenAI · GPT-6 Luna",
  gemini: "Google · Gemini Flash-Lite",
  ollama: "Lokal · Ollama",
} as const;

export type Task = keyof typeof tasks;
export type Model = keyof typeof models;
const task = z.enum(Object.keys(tasks) as Task[]);
const mode = z.enum(["off", "shadow"]);
const model = z.enum(Object.keys(models) as Model[]);
const localName = z.string().trim().max(120).regex(/^[a-zA-Z0-9._:/-]+$/);
const assignment = z.discriminatedUnion("model", [
  z.strictObject({ model: model.exclude(["ollama"]) }),
  z.strictObject({ model: z.literal("ollama"), localModel: localName }),
]);

export const decisionSchema = z.strictObject({
  mode,
  assignments: z.partialRecord(task, assignment),
}).refine(c => c.mode === "off" || Object.keys(c.assignments).length > 0);

export type DecisionConfig = z.infer<typeof decisionSchema>;
export const defaults: DecisionConfig = {
  mode: "off",
  assignments: {
    recheck: { model: "haiku" }, evidence: { model: "haiku" },
    duplicates: { model: "haiku" }, research: { model: "haiku" },
  },
};

// Frühere Einstellungen verwendeten ein gemeinsames Modell für alle ausgewählten Aufgaben.
const legacy = z.strictObject({ mode, model, tasks: z.array(task), localModel: z.string() });

export function readDecisionConfig(value: unknown): DecisionConfig {
  const old = legacy.safeParse(value);
  if (old.success) {
    const { mode, model, tasks, localModel } = old.data;
    const target = model === "ollama" ? { model, localModel } : { model };
    value = { mode, assignments: Object.fromEntries(tasks.map(id => [id, target])) };
  }
  const parsed = decisionSchema.safeParse(value);
  return parsed.success ? parsed.data : defaults;
}
