import { getSnapshot } from "@/lib/db";
import { enqueueTopic, followTopicCheck } from "@/lib/pipeline";
import { claudeReady } from "@/lib/settings";

export async function POST(req: Request, { params }: { params: Promise<{ id: string; topicId: string }> }) {
  const { id, topicId } = await params;
  const s = getSnapshot(id);
  if (!s?.topics.some(t => t.id === topicId)) return Response.json({ error: "Thema nicht gefunden." }, { status: 404 });
  const body = await req.json().catch(() => null);
  if (s.session.source === "demo" || (body?.follow !== false && !claudeReady())) return Response.json({ error: "Für diese Folge ist keine Prüfung verfügbar." }, { status: 400 });
  if (typeof body?.follow === "boolean") {
    followTopicCheck(id, body.follow);
    return Response.json({ ok: true });
  }
  if (!Array.isArray(body?.claimIds) || !body.claimIds.every((x: unknown) => typeof x === "string")) {
    return Response.json({ error: "Aussagen für die Prüfung fehlen." }, { status: 400 });
  }
  return Response.json({ queued: enqueueTopic(id, topicId, new Set(body.claimIds)) });
}
