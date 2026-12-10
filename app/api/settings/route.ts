import { testAnthropic } from "@/lib/claude";
import { cliAuthStatus } from "@/lib/claude-cli";
import { isFreeOpenCodeModel, openCodeStatus } from "@/lib/opencode-cli";
import { testDeepgram } from "@/lib/deepgram";
import { getSettings, publicSettings, saveSettings, type LlmProvider } from "@/lib/settings";
import { checkBacklog } from "@/lib/pipeline";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(publicSettings());
}

const PROVIDERS: LlmProvider[] = ["anthropic", "claude-cli", "opencode"];

function providerOf(value: unknown, legacy?: boolean): LlmProvider | undefined {
  if (typeof value === "string" && (PROVIDERS as string[]).includes(value)) return value as LlmProvider;
  if (typeof legacy === "boolean") return legacy ? "claude-cli" : "anthropic";
  return undefined;
}

/** Speichert Keys erst, nachdem sie erfolgreich getestet wurden. */
export async function POST(req: Request) {
  const body = (await req.json()) as { anthropicKey?: string; deepgramKey?: string; autoCheckThreshold?: number; checkQuality?: "fast" | "thorough"; useSubscription?: boolean; useSubscriptionAux?: boolean; subscriptionApiFallback?: boolean; llmProvider?: string; llmProviderAux?: string; opencodeModel?: string; opencodeAuxModel?: string };
  const errors: Record<string, string> = {};
  const patch: Record<string, unknown> = {};
  const a = body.anthropicKey?.trim();
  const d = body.deepgramKey?.trim();
  if (a) {
    try {
      await testAnthropic(a);
      patch.anthropicKey = a;
    } catch (e) {
      errors.anthropic = `Anthropic lehnt den Key ab: ${e instanceof Error ? e.message.slice(0, 160) : e}`;
    }
  }
  if (d) {
    try {
      await testDeepgram(d);
      patch.deepgramKey = d;
    } catch (e) {
      errors.deepgram = e instanceof Error ? e.message : String(e);
    }
  }
  let queued = 0;
  if (typeof body.autoCheckThreshold === "number") {
    const next = Math.max(0, Math.min(1.01, body.autoCheckThreshold));
    const before = getSettings().autoCheckThreshold;
    patch.autoCheckThreshold = next;
    if (next < before) queued = checkBacklog(next);
  }
  if (body.checkQuality === "fast" || body.checkQuality === "thorough") patch.checkQuality = body.checkQuality;
  if (typeof body.subscriptionApiFallback === "boolean") patch.subscriptionApiFallback = body.subscriptionApiFallback;

  const checkProvider = providerOf(body.llmProvider, body.useSubscription);
  const auxProvider = providerOf(body.llmProviderAux, body.useSubscriptionAux);
  const wantsClaude = checkProvider === "claude-cli" || auxProvider === "claude-cli";
  const wantsOpenCode = checkProvider === "opencode" || auxProvider === "opencode";
  const claudeAuth = wantsClaude ? await cliAuthStatus() : null;
  const openCode = wantsOpenCode ? await openCodeStatus() : null;

  const applyProvider = (provider: LlmProvider | undefined, key: "llmProvider" | "llmProviderAux", legacyKey: "useSubscription" | "useSubscriptionAux", errorKey: string) => {
    if (!provider) return;
    if (provider === "claude-cli") {
      if (claudeAuth!.ok) {
        patch[key] = provider;
        patch[legacyKey] = true;
      } else {
        errors[errorKey] = `${claudeAuth!.error} Im Terminal einmal „claude“ starten und mit dem Abo anmelden.`;
      }
      return;
    }
    if (provider === "opencode") {
      if (openCode!.ok) {
        patch[key] = provider;
        patch[legacyKey] = false;
      } else {
        errors[errorKey] = openCode!.error ?? "OpenCode wurde nicht gefunden.";
      }
      return;
    }
    patch[key] = provider;
    patch[legacyKey] = false;
  };
  applyProvider(checkProvider, "llmProvider", "useSubscription", "subscription");
  applyProvider(auxProvider, "llmProviderAux", "useSubscriptionAux", "subscriptionAux");

  if (body.opencodeModel !== undefined) {
    if (isFreeOpenCodeModel(body.opencodeModel)) patch.opencodeModel = body.opencodeModel;
    else errors.opencodeModel = "Bitte ein kostenloses OpenCode-Modell aus der Liste wählen.";
  }
  if (body.opencodeAuxModel !== undefined) {
    if (isFreeOpenCodeModel(body.opencodeAuxModel)) patch.opencodeAuxModel = body.opencodeAuxModel;
    else errors.opencodeAuxModel = "Bitte ein kostenloses OpenCode-Modell aus der Liste wählen.";
  }

  saveSettings(patch);
  return Response.json({ ...publicSettings(), errors, queued });
}
