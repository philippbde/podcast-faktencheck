import { getSnapshot } from "@/lib/db";
import { addUserClaim } from "@/lib/pipeline";
import { claudeReady } from "@/lib/settings";

/** „Diese Stelle prüfen“: legt zu einer Transkriptstelle einen Fakt an und startet die Prüfung. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { segmentId?: unknown; text?: unknown };
  const s = getSnapshot(id);
  if (!s) return Response.json({ error: "Folge nicht gefunden" }, { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "In der Demo werden keine echten Prüfungen gestartet." }, { status: 400 });
  if (!claudeReady(undefined, "check", s.session.aiProfile)) return Response.json({ error: "Claude ist nicht erreichbar: Abo in den Einstellungen einschalten oder einen API-Key hinterlegen." }, { status: 400 });
  if (typeof body.segmentId !== "string") return Response.json({ error: "Textstelle fehlt" }, { status: 400 });
  const text = typeof body.text === "string" ? body.text : undefined;
  const r = addUserClaim(id, body.segmentId, text);
  if (!r) return Response.json({ error: "Textstelle nicht gefunden" }, { status: 404 });
  return Response.json({ ok: true, ...r });
}
