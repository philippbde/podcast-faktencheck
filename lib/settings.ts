import { resolveRoute, type Profile, profileSchema, routingSchema, type Routing, type Stage } from "./model-router";
import { upgradeModels } from "./models";
import fs from "node:fs";
import path from "node:path";

/** Lokale Einstellungen (API-Keys, Prüfschwelle). Liegen in data/settings.json, nie im Browser. */
export interface Settings {
  shadow?: false | import("./comparison").Shadow;
  profiles?: import("./model-router").Profile[];
  routing?: Routing;
  decisions?: import("./decisions").DecisionConfig;
  anthropicKey: string;
  /** Für die Decisions API und OpenAI-Modelle; ohne Eintrag gilt OPENAI_API_KEY. */
  openaiKey?: string;
  deepgramKey: string;
  /** Fakten ab dieser Relevanz werden automatisch geprüft (0–1) */
  autoCheckThreshold: number;
  /** "fast" = Sonnet (günstig), "thorough" = Opus (gründlicher, ca. doppelt so teuer) */
  checkQuality: "fast" | "thorough";
  /** Faktenchecks über das Claude-Abo; auch Vorgabe für ältere Einstellungen ohne separate Auswahl. */
  useSubscription: boolean;
  /** Optional getrennte Wahl für Gliederung, Sprecherzuordnung und Kontextrecherche. */
  useSubscriptionAux?: boolean;
  /** Nur auf ausdrücklichen Wunsch nach Abo-Fehlern die kostenpflichtige API nutzen. */
  subscriptionApiFallback: boolean;
  /**
   * Vorbereitet, nicht in der Oberfläche: Grundlage der Kostenbremse. Standard "paid" (bezahlter Betrag,
   * Abo zählt 0 $). "list" rechnet mit dem Listenpreis aller Aufrufe, auch über das Abo.
   */
  throttleBasis?: "paid" | "list";
}

const FILE = path.join(process.cwd(), "data", "settings.json");
const DEFAULTS: Settings = { anthropicKey: "", deepgramKey: "", autoCheckThreshold: 0.75, checkQuality: "fast", useSubscription: true, subscriptionApiFallback: false };

export function getSettings(): Settings {
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {}
  if (saved.profiles) saved.profiles = profileSchema.array().parse(upgradeModels(saved.profiles));
  if (saved.routing !== undefined) saved.routing = routingSchema.parse(upgradeModels(saved.routing));
  return {
    ...DEFAULTS,
    ...saved,
    anthropicKey: saved.anthropicKey || process.env.ANTHROPIC_API_KEY || "",
    deepgramKey: saved.deepgramKey || process.env.DEEPGRAM_API_KEY || "",
  };
}

/** Einzige Stelle, die den OpenAI-Key liefert. */
export const openaiKey = (s: Pick<Settings, "openaiKey"> = getSettings()) => s.openaiKey || process.env.OPENAI_API_KEY || "";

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
  const mask = (k: string) => (k ? `…${k.slice(-4)}` : null);
  return { anthropic: mask(s.anthropicKey), deepgram: mask(s.deepgramKey), openai: mask(openaiKey(s)), selectionActive: !!openaiKey(s) && s.decisions?.selection === "on", autoCheckThreshold: s.autoCheckThreshold, checkQuality: s.checkQuality, useSubscription: s.useSubscription, useSubscriptionAux: s.useSubscriptionAux ?? s.useSubscription, subscriptionApiFallback: s.subscriptionApiFallback };
}

/** Kann die App Claude erreichen – über das Abo oder einen API-Key? */
export function claudeReady(s: Settings = getSettings(), stage: Stage | "aux" | "check" = "check", profile?: Profile) {
  if (profile) s = { ...s, ...profile };
  const id = stage === "aux" ? "Gliederung" : stage === "check" ? "Faktencheck" : stage;
  return resolveRoute(id, s).targets.some(t => t.via !== "API" || (t.model.startsWith("claude-") ? !!s.anthropicKey :
    t.model.startsWith("gemini") ? !!process.env.GEMINI_API_KEY : !!openaiKey(s)));
}
