import { getSnapshot } from "@/lib/db";
import { enqueueCheck } from "@/lib/pipeline";
import { getSettings } from "@/lib/settings";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string; claimId: string }> }) {
  const { id, claimId } = await params;
  const s = getSnapshot(id);
  if (!s?.claims.some((c) => c.id === claimId)) return Response.json({ error: "Fakt nicht gefunden" }, { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "In der Demo werden keine echten Prüfungen gestartet." }, { status: 400 });
  if (!getSettings().anthropicKey) return Response.json({ error: "Bitte zuerst den Anthropic-Key in den Einstellungen hinterlegen." }, { status: 400 });
  enqueueCheck(id, claimId);
  return Response.json({ ok: true });
}
