import fs from "node:fs";
import path from "node:path";
import { DEFAULT_FREE_MODEL, FREE_OPENCODE_MODELS, isFreeOpenCodeModel } from "./opencode-cli";

/** Welche Modelle die App für ihre KI-Aufgaben nutzt. */
export type LlmProvider = "anthropic" | "claude-cli" | "opencode";
export type LlmPurpose = "check" | "aux";

const PROVIDERS: LlmProvider[] = ["anthropic", "claude-cli", "opencode"];

/** Lokale Einstellungen (API-Keys, Prüfschwelle). Liegen in data/settings.json, nie im Browser. */
export interface Settings {
  anthropicKey: string;
  deepgramKey: string;
  /** Fakten ab dieser Relevanz werden automatisch geprüft (0–1) */
  autoCheckThreshold: number;
  /** "fast" = Sonnet (günstig), "thorough" = Opus (gründlicher, ca. doppelt so teuer) */
  checkQuality: "fast" | "thorough";
  /**
   * Anbieter je Aufgabe. Fehlt das Feld (alte Einstellungen), gilt der
   * bisherige Schalter: an = Claude-Abo, aus = Anthropic-API.
   */
  llmProvider?: LlmProvider;
  llmProviderAux?: LlmProvider;
  /** Kostenloses OpenCode-Modell für Faktenchecks (provider/opencode). */
  opencodeModel: string;
  /** Kostenloses OpenCode-Modell für Gliederung & Co.; Standard: opencodeModel. */
  opencodeAuxModel?: string;
  /** Altbestand: Faktenchecks über das Claude-Abo. Wird aus llmProvider abgeleitet. */
  useSubscription: boolean;
  /** Altbestand: getrennte Wahl für Gliederung, Sprecherzuordnung und Kontextrecherche. */
  useSubscriptionAux?: boolean;
  /** Nur auf ausdrücklichen Wunsch nach einem Fehler im Abo-/Free-Modus die kostenpflichtige API nutzen. */
  subscriptionApiFallback: boolean;
}

const FILE = path.join(process.cwd(), "data", "settings.json");
const DEFAULTS: Settings = { anthropicKey: "", deepgramKey: "", autoCheckThreshold: 0.75, checkQuality: "fast", useSubscription: true, subscriptionApiFallback: false, opencodeModel: DEFAULT_FREE_MODEL };

function providerOr(value: unknown): LlmProvider | undefined {
  return typeof value === "string" && (PROVIDERS as string[]).includes(value) ? (value as LlmProvider) : undefined;
}

/** Anbieter für eine Aufgabe; alte Einstellungen ohne llmProvider bleiben gültig. */
export function llmProviderFor(s: Settings, purpose: LlmPurpose): LlmProvider {
  const explicit = providerOr(purpose === "aux" ? s.llmProviderAux : s.llmProvider);
  if (explicit) return explicit;
  const subscribed = purpose === "aux" ? s.useSubscriptionAux ?? s.useSubscription : s.useSubscription;
  return subscribed ? "claude-cli" : "anthropic";
}

/** Kostenloses OpenCode-Modell für eine Aufgabe; ungültige Einträge fallen auf den Standard zurück. */
export function openCodeModelFor(s: Settings, purpose: LlmPurpose): string {
  const model = purpose === "aux" ? s.opencodeAuxModel ?? s.opencodeModel : s.opencodeModel;
  return isFreeOpenCodeModel(model) ? model : DEFAULT_FREE_MODEL;
}

export function getSettings(): Settings {
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {}
  return {
    ...DEFAULTS,
    ...saved,
    anthropicKey: saved.anthropicKey || process.env.ANTHROPIC_API_KEY || "",
    deepgramKey: saved.deepgramKey || process.env.DEEPGRAM_API_KEY || "",
    opencodeModel: isFreeOpenCodeModel(saved.opencodeModel) ? saved.opencodeModel : DEFAULT_FREE_MODEL,
    opencodeAuxModel: isFreeOpenCodeModel(saved.opencodeAuxModel) ? saved.opencodeAuxModel : undefined,
  };
}

export function saveSettings(patch: Partial<Settings>) {
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {}
  const next = { ...saved };
  for (const [k, v] of Object.entries(patch)) if (v !== undefined && v !== null) (next as Record<string, unknown>)[k] = v;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
}

/** Für die Oberfläche: nur ob ein Key da ist und seine letzten Zeichen. */
export function publicSettings() {
  const s = getSettings();
  const provider = llmProviderFor(s, "check");
  const providerAux = llmProviderFor(s, "aux");
  return {
    anthropic: s.anthropicKey ? `…${s.anthropicKey.slice(-4)}` : null,
    deepgram: s.deepgramKey ? `…${s.deepgramKey.slice(-4)}` : null,
    autoCheckThreshold: s.autoCheckThreshold,
    checkQuality: s.checkQuality,
    llmProvider: provider,
    llmProviderAux: providerAux,
    opencodeModel: openCodeModelFor(s, "check"),
    opencodeAuxModel: openCodeModelFor(s, "aux"),
    opencodeModels: FREE_OPENCODE_MODELS,
    useSubscription: provider === "claude-cli",
    useSubscriptionAux: providerAux === "claude-cli",
    subscriptionApiFallback: s.subscriptionApiFallback,
  };
}

/** Kann die App KI-Aufgaben ausführen – über Abo, Free-Modell oder einen API-Key? */
export function llmReady(s: Settings = getSettings(), purpose: LlmPurpose = "check") {
  const provider = llmProviderFor(s, purpose);
  if (provider === "opencode") return true;
  if (provider === "claude-cli") return true;
  return !!s.anthropicKey;
}

/** Altname: `llmReady` deckt jetzt auch den Free-Modus ab. */
export const claudeReady = llmReady;
