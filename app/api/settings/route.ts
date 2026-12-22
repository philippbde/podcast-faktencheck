import { testAnthropic } from "@/lib/claude";
import { cliAuthStatus } from "@/lib/claude-cli";
import { testDeepgram } from "@/lib/deepgram";
import { testOpenAI } from "@/lib/openai-decisions";
import { getSettings, publicSettings, saveSettings } from "@/lib/settings";
import { checkBacklog } from "@/lib/pipeline";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(publicSettings());
}

/** Speichert Keys erst, nachdem sie erfolgreich getestet wurden. */
export async function POST(req: Request) {
  const body = (await req.json()) as { anthropicKey?: string; deepgramKey?: string; openaiKey?: string; autoCheckThreshold?: number; checkQuality?: "fast" | "thorough"; useSubscription?: boolean; useSubscriptionAux?: boolean; subscriptionApiFallback?: boolean };
  const errors: Record<string, string> = {};
  const patch: Record<string, unknown> = {};
  const a = body.anthropicKey?.trim();
  const d = body.deepgramKey?.trim();
  const o = body.openaiKey?.trim();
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
  if (o) {
    try {
      await testOpenAI(o);
      patch.openaiKey = o;
    } catch (e) {
      errors.openai = e instanceof Error ? e.message : String(e);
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
  const auth = body.useSubscription === true || body.useSubscriptionAux === true ? await cliAuthStatus() : null;
  if (body.useSubscription === false) patch.useSubscription = false;
  if (body.useSubscription === true) {
    const st = auth!;
    if (st.ok) patch.useSubscription = true;
    else errors.subscription = `${st.error} Im Terminal einmal „claude“ starten und mit dem Abo anmelden.`;
  }
  if (body.useSubscriptionAux === false) patch.useSubscriptionAux = false;
  if (body.useSubscriptionAux === true) {
    const st = auth!;
    if (st.ok) patch.useSubscriptionAux = true;
    else errors.subscriptionAux = `${st.error} Im Terminal einmal „claude“ starten und mit dem Abo anmelden.`;
  }
  saveSettings(patch);
  return Response.json({ ...publicSettings(), errors, queued });
}
