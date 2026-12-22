/**
 * Alle Modellnamen der App. Fällt ein Name weg, kommt er in RENAMED: Gespeicherte Regeln, Profile und Folgen
 * werden beim Lesen übersetzt, sonst scheitert die strenge Prüfung der Einstellungen.
 */
export const HAIKU = "claude-haiku-5-5";
export const SONNET = "claude-sonnet-5-5";
/** Recherchiert gründlicher, braucht aber rund dreimal so lange; im Vergleich vom 22.12.2026 deshalb nicht Standard (docs/sanierungsplan.md). */
export const SONNET_NEW = "claude-sonnet-5-6";
export const OPUS = "claude-opus-5-5";
/** Einziges Modell der Decisions API, dazu über Chat Completions wählbar. */
export const LUNA = "gpt-6-luna";
export const GEMINI = "gemini-3.1-flash-lite";

export const CLAUDE_MODELS = [HAIKU, SONNET, SONNET_NEW, OPUS] as const;

/** Auswahl in der KI-Steuerung */
export const models = {
  codex: "OpenAI · Codex (ChatGPT)",
  [LUNA]: "OpenAI · GPT-6 Luna",
  [GEMINI]: "Google · Gemini 3.1 Flash-Lite",
  ollama: "Ollama · lokal",
  [HAIKU]: "Haiku 5.5",
  [SONNET]: "Sonnet 5.5",
  [SONNET_NEW]: "Sonnet 5.6",
  [OPUS]: "Opus 5.5",
} as const;
export type Model = keyof typeof models;

const RENAMED: Record<string, Model> = {
  "gpt-4.1-mini": LUNA,
};

/** Übersetzt weggefallene Modellnamen in gespeicherten Einstellungen (`model` und `specialistModel`, beliebig tief). */
export function upgradeModels<T>(value: T): T {
  if (Array.isArray(value)) return value.map(upgradeModels) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k,
    (k === "model" || k === "specialistModel") && typeof v === "string" && Object.hasOwn(RENAMED, v) ? RENAMED[v] : upgradeModels(v)])) as T;
}

/** „claude-sonnet-5-5“ → „Claude Sonnet“, auch für ältere Versionen im Verbrauch. */
export function claudeFamily(model: string): string | undefined {
  const family = /^claude-(haiku|sonnet|opus)-/.exec(model)?.[1];
  return family && `Claude ${family[0].toUpperCase()}${family.slice(1)}`;
}
