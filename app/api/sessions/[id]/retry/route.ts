import { getSnapshot } from "@/lib/db";
import { liftPause, refineSession, retrySession } from "@/lib/pipeline";
import { claudeReady } from "@/lib/settings";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return Response.json({ error: "Folge nicht gefunden." }, { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "In der Demo nicht verfügbar." }, { status: 400 });
  if (!claudeReady(undefined, "aux", s.session.aiProfile)) return Response.json({ error: "Claude ist nicht erreichbar: Abo in den Einstellungen einschalten oder einen API-Key hinterlegen." }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  if (body?.refine === true) {
    return Response.json({ ok: true, queued: refineSession(id) });
  }
  const t = typeof body?.t === "number" && Number.isFinite(body.t) ? Math.max(0, body.t) : 0;
  liftPause();
  const queued = retrySession(id, t);
  return Response.json({ ok: true, queued });
}
