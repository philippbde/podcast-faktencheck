import { z } from "zod";
import type { Settings } from "./settings";
import type { Spend } from "./claude";

export const models = {
  codex: "OpenAI · Codex (ChatGPT)",
  "gpt-4.1-mini": "OpenAI · GPT-4.1 mini",
  "gemini-3.1-flash-lite": "Google · Gemini 3.1 Flash-Lite",
  "ollama": "Ollama · lokal",
  "claude-haiku-5-5": "Haiku 5.5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-opus-5-5": "Opus 5.5",
} as const;
export type Model = keyof typeof models;
export const stages = {
  Gliederung: "Themen und Aussagen aus dem Transkript extrahieren",
  Kontrollgang: "Gliederung überprüfen und korrigieren",
  Gewichtung: "Relevanz anhand des Hörerfokus bewerten",
  Sprecherzuordnung: "Namen und Rollen zuordnen",
  Recherche: "Kontext zur Folge im Web recherchieren",
  Faktencheck: "Aussagen mit Quellen prüfen",
  Einordnung: "Befunde im Gesprächskontext bewerten",
  Übersicht: "Folge zusammenfassen",
};
export type Stage = keyof typeof stages;
export const stageIds = Object.keys(stages) as Stage[];
export const modelIds = Object.keys(models) as Model[];
export function supported(stage: Stage, model: Model) {
  if (model === "codex") return stage !== "Recherche" && stage !== "Faktencheck";
  return model.startsWith("claude-") || ["Gewichtung", "Sprecherzuordnung", "Einordnung", "Übersicht"].includes(stage);
}
export function access(model: Model) {
  return model === "ollama" ? "Lokal" : model === "codex" || model.startsWith("claude-") ? "Abo" : "API";
}
const target = z.strictObject({ model: z.enum(modelIds), via: z.enum(["API", "Abo", "Lokal"]) });
const rule = target.extend({
  effort: z.enum(["auto", "low", "medium", "high"]),
  searches: z.number().int().min(1).max(12).optional(),
  timeout: z.number().int().min(15).max(900).optional(),
  fallback: target.optional(),
  allowPaidFallback: z.literal(true).optional(),
}).refine(r => !r.fallback || r.model !== r.fallback.model || r.via !== r.fallback.via)
  .refine(r => (r.fallback?.via === "API") === !!r.allowPaidFallback);
export const routingSchema = z.strictObject({
  version: z.literal(1),
  localModel: z.string().trim().regex(/^[a-zA-Z0-9._:/-]{1,120}$/).optional(),
  specialist: z.boolean().optional(),
  specialistModel: z.enum(["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]).optional(),
  routes: z.partialRecord(z.enum(stageIds), rule),
}).refine(c => stageIds.every(id => {
  const r = c.routes[id];
  if (!r) return true;
  return (id === "Faktencheck" || r.searches === undefined) && [r, r.fallback].every(t => !t ||
    (supported(id, t.model) && (t.model.startsWith("claude-") ? t.via !== "Lokal" : t.via === access(t.model))
      && (t.model !== "ollama" || !!c.localModel)));
}));
export const profileSchema = z.strictObject({
  name: z.string().trim().min(1).max(64), routing: routingSchema,
  useSubscription: z.boolean(), useSubscriptionAux: z.boolean(), subscriptionApiFallback: z.boolean(),
  checkQuality: z.enum(["fast", "thorough"]),
});
export type Profile = z.infer<typeof profileSchema>;
export type Routing = z.infer<typeof routingSchema>;
export type Rule = NonNullable<Routing["routes"][Stage]>;
export type Target = z.infer<typeof target>;
type Effort = Exclude<Rule["effort"], "auto">;
export type Defaults = Pick<Settings, "useSubscription" | "useSubscriptionAux" | "checkQuality" | "subscriptionApiFallback">;

export function standard(stage: Stage, st: Defaults): Rule {
  const check = stage === "Faktencheck";
  const abo = check ? st.useSubscription : st.useSubscriptionAux ?? st.useSubscription;
  const light = stage === "Gliederung" || stage === "Gewichtung" || stage === "Sprecherzuordnung";
  const model = light ? "claude-haiku-5-5" : check && st.checkQuality === "thorough" ? "claude-opus-5-5" : "claude-sonnet-5-5";
  return { model, via: abo ? "Abo" : "API", effort: "auto" };
}

export function resolveRoute(stage: Stage, st: Settings, fast = false, complex = false, specialist = false) {
  const custom = st.routing?.routes[stage];
  const base = custom ?? standard(stage, st);
  const brake = stage === "Faktencheck" && fast;
  const elevated = stage === "Faktencheck" && !brake && specialist && !!st.routing?.specialist;
  const primary = elevated && st.routing?.specialistModel ? { ...base, model: st.routing.specialistModel } : base;
  const thorough = stage === "Faktencheck" && !brake && (st.checkQuality === "thorough" || elevated);
  const auto = stage === "Faktencheck" ? thorough ? "high" : complex ? "medium" : "low"
    : ["Kontrollgang", "Einordnung", "Übersicht"].includes(stage) ? "medium" : "low";
  const effort: Effort = elevated ? "high" : brake || primary.effort === "auto" ? auto : primary.effort;
  const fallback = custom ? custom.fallback : primary.via === "Abo" && st.subscriptionApiFallback && st.anthropicKey
    ? { via: "API" as const, model: primary.model } : undefined;
  const targets: Target[] = [];
  for (const t of [primary, fallback]) {
    if (!t) continue;
    const model = brake && t.model === "claude-opus-5-5" ? "claude-sonnet-5-5" : t.model;
    if (!targets.some(v => v.model === model && v.via === t.via)) targets.push({ via: t.via, model });
  }
  return { stage, elevated, requested: primary.model, targets, effort, thorough, brake, custom: !!custom, timeout: primary.timeout, searches: primary.searches,
    checkQuality: st.checkQuality, threshold: st.autoCheckThreshold, useSubscription: st.useSubscription,
    useSubscriptionAux: st.useSubscriptionAux ?? st.useSubscription, apiFallback: fallback?.via === "API" };
}
export type Plan = ReturnType<typeof resolveRoute>;
export type Attempt = Target & Pick<Plan, "effort" | "thorough" | "custom"> & { signal?: AbortSignal };

// Only retry before the caller applies the result. Keep charges from failed attempts.
export async function executeRoute<T extends { cost: Spend[] }>(plan: Plan, parent: AbortSignal | undefined,
  run: (attempt: Attempt) => Promise<T>): Promise<T> {
  let cost: Spend[] = [];
  // Ein Limit des Abos bleibt auch dann erkennbar, wenn danach das Ersatzmodell scheitert.
  let limitUntil: number | undefined;
  for (const [index, target] of plan.targets.entries()) {
    const timer = plan.timeout ? AbortSignal.timeout(plan.timeout * 1000) : undefined;
    const signal = timer ? parent ? AbortSignal.any([parent, timer]) : timer : parent;
    try {
      signal?.throwIfAborted();
      const result = await run({ ...target, effort: plan.effort, thorough: plan.thorough, custom: plan.custom, signal });
      if (signal?.aborted) throw Object.assign(new Error("Auftrag abgebrochen oder Zeitlimit erreicht."), { cost: result.cost });
      return { ...result, cost: [...cost, ...result.cost.map(s => ({ ...s, plan, attempt: index }))] };
    } catch (error) {
      const failed = (error as { cost?: Spend[] })?.cost ?? [];
      limitUntil ??= (error as { limitUntil?: number })?.limitUntil;
      if (parent?.aborted || index + 1 === plan.targets.length) {
        const charges = index ? [...cost, ...failed] : failed;
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { cost: charges, plan, attempt: index, ...(limitUntil ? { limitUntil } : {}) });
      }
      cost = failed.map(s => ({ ...s, plan, attempt: index }));
    }
  }
  throw new Error("Kein Modell zugewiesen.");
}
