import { resolveRoute, type Profile, type Stage } from "./model-router";
import { getSettings } from "./settings";
import { clearSubscriptionPause, subscriptionPause, type SubscriptionPause } from "./subscription-activity";

export const clearPause = clearSubscriptionPause;

/** Irgendein Limit des Abos ist gerade erreicht (auch wenn es nur für ein Modell gilt). */
export const pauseActive = () => !!subscriptionPause("opus sonnet");

/** Muss diese Aufgabe auf das Ende des Abo-Limits warten? null, sobald ein eingetragenes Modell antworten kann. */
export function stagePause(stage: Stage, profile?: Profile): SubscriptionPause | null {
  if (!pauseActive()) return null;
  const { targets } = resolveRoute(stage, { ...getSettings(), ...profile });
  let first: SubscriptionPause | null = null;
  for (const t of targets) {
    const pause = t.via === "Abo" && t.model.startsWith("claude-") ? subscriptionPause(t.model) : null;
    if (!pause) return null;
    if (!first || pause.resumeAt < first.resumeAt) first = pause;
  }
  return first;
}
