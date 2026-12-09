import { getSnapshot } from "@/lib/db";
import { enqueueTopic } from "@/lib/pipeline";
import { claudeReady } from "@/lib/settings";

export async function POST(req: Request, { params }: { params: Promise<{ id: string; topicId: string }> }) {
  const { id, topicId } = await params;
  const s = getSnapshot(id);
  if (!s?.topics.some(t => t.id === topicId)) return Response.json({ error: "Thema nicht gefunden." }, { status: 404 });
  const body = await req.json().catch(() => null);
  if (s.session.source === "demo" || !claudeReady()) return Response.json({ error: "Für diese Folge ist keine Prüfung verfügbar." }, { status: 400 });
  if (!Array.isArray(body?.claimIds) || !body.claimIds.every((x: unknown) => typeof x === "string")) {
    return Response.json({ error: "Aussagen für die Prüfung fehlen." }, { status: 400 });
  }
  if (body.through !== undefined && (!Number.isFinite(body.through) || body.through < 0)) {
    return Response.json({ error: "Ungültige Wiedergabeposition." }, { status: 400 });
  }
  const subject = body.subject;
  if (subject !== undefined && (!subject || typeof subject.ownerId !== "string" ||
    !(subject.researchGroup === null || (typeof subject.researchGroup === "string" && subject.researchGroup.trim())))) {
    return Response.json({ error: "Ungültiger Gesprächsgegenstand." }, { status: 400 });
  }
  return Response.json({ queued: enqueueTopic(id, topicId, new Set(body.claimIds), subject, body.through) });
}
