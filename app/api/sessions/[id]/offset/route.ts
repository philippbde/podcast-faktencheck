import { applyAndPublish, getSnapshot } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Episoden: Versatz zwischen Player und Transkript (Sekunden, Playerzeit = Transkriptzeit + Versatz). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return Response.json({ error: "Folge nicht gefunden." }, { status: 404 });
  if (s.session.source !== "episode") return Response.json({ error: "Nur bei geladenen Folgen möglich." }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) as { offset?: unknown };
  const offset = Number(body.offset);
  if (!Number.isFinite(offset) || Math.abs(offset) > 4 * 3600) return Response.json({ error: "Ungültiger Versatz." }, { status: 400 });
  applyAndPublish(id, { type: "session_meta", patch: { audioOffset: Math.round(offset * 10) / 10 } });
  return Response.json({ ok: true });
}
