import { z } from "zod";
import { candidate, cases, shadowSchema } from "@/lib/comparison";
import { getSettings, saveSettings } from "@/lib/settings";
import { trial } from "@/lib/compare-server";

function available(model: string) {
  if (model === "ollama") return !!getSettings().routing?.localModel;
  if (model.startsWith("gpt")) return !!process.env.OPENAI_API_KEY;
  if (model.startsWith("gemini")) return !!process.env.GEMINI_API_KEY;
  return true;
}

export async function PUT(req: Request) {
  const parsed = shadowSchema.or(z.literal(false)).safeParse(await req.json().catch(() => null));
  if (!parsed.success || (parsed.data && !available(parsed.data.model))) return Response.json({ error: "Bitte Zugang und Limits prüfen." }, { status: 400 });
  saveSettings({ shadow: parsed.data });
  return Response.json({ ok: true });
}

let busy = false;
export async function POST(req: Request) {
  if (req.headers.get("content-type") !== "application/json") return new Response(null, { status: 415 });
  const parsed = z.strictObject({ model: candidate, run: z.literal(true) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success || !available(parsed.data.model)) return Response.json({ error: "Zugang fehlt." }, { status: 400 });
  if (busy) return Response.json({ error: "Ein Test läuft bereits." }, { status: 409 });
  busy = true;
  try {
    const local = getSettings().routing?.localModel;
    for (const [a,b,expected] of cases) {
      if (req.signal.aborted) break;
      const result = await trial("", parsed.data.model, a, b, local, expected);
      if (result.duplicate === null) return Response.json({ error: "Modellaufruf fehlgeschlagen. Test gestoppt." }, { status: 502 });
    }
    return Response.json({ ok: true });
  } finally { busy = false; }
}
