import { decisionSchema } from "@/lib/decisions";
import { saveSettings } from "@/lib/settings";

export async function PUT(request: Request) {
  const result = decisionSchema.safeParse(await request.json().catch(() => null));
  if (!result.success) return Response.json({ error: "Ungültige Konfiguration." }, { status: 400 });
  saveSettings({ decisions: result.data });
  return Response.json(result.data);
}
