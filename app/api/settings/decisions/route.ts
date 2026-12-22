import { decisionSchema } from "@/lib/decisions";
import { getSettings, openaiKey, saveSettings } from "@/lib/settings";

export async function PUT(request: Request) {
  const result = decisionSchema.safeParse(await request.json().catch(() => null));
  if (!result.success) return Response.json({ error: "Ungültige Konfiguration." }, { status: 400 });
  if (Object.values(result.data).some(mode => mode !== "off") && !openaiKey(getSettings()))
    return Response.json({ error: "Zum Einschalten fehlt ein OpenAI-Key in den Einstellungen." }, { status: 400 });
  saveSettings({ decisions: result.data });
  return Response.json(result.data);
}
