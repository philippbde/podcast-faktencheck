import { testAnthropic } from "@/lib/claude";
import { testDeepgram } from "@/lib/deepgram";
import { getSettings, publicSettings, saveSettings } from "@/lib/settings";
import { checkBacklog } from "@/lib/pipeline";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(publicSettings());
}

/** Speichert Keys erst, nachdem sie erfolgreich getestet wurden. */
export async function POST(req: Request) {
  const body = (await req.json()) as { anthropicKey?: string; deepgramKey?: string; autoCheckThreshold?: number; checkQuality?: "fast" | "thorough" };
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
  saveSettings(patch);
  return Response.json({ ...publicSettings(), errors, queued });
}
