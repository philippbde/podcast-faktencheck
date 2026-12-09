import { centralClaim, contextAt } from "@/lib/tree";
import { applyAndPublish, getSnapshot } from "@/lib/db";
import { enqueueTopic } from "@/lib/pipeline";
import { claudeReady } from "@/lib/settings";

export async function POST(req: Request, { params }: { params: Promise<{ id: string; topicId: string }> }) {
  const { id, topicId } = await params;
  const s = getSnapshot(id);
  if (!s?.topics.some(t => t.id === topicId)) return Response.json({ error: "Thema nicht gefunden." }, { status: 404 });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error: "Ungültige Anfrage." }, { status: 400 });
  if (s.session.source === "demo" || !claudeReady()) return Response.json({ error: "Für diese Folge ist keine Prüfung verfügbar." }, { status: 400 });
  if (body.through !== undefined && (!Number.isFinite(body.through) || body.through < 0)) {
    return Response.json({ error: "Ungültige Wiedergabeposition." }, { status: 400 });
  }
  const subject = body.subject;
  if (subject !== undefined && (!subject || typeof subject.ownerId !== "string" ||
    !(subject.researchGroup === null || (typeof subject.researchGroup === "string" && subject.researchGroup.trim())))) {
    return Response.json({ error: "Ungültiger Gesprächsgegenstand." }, { status: 400 });
  }
  if (typeof body.centralClaimId === "string") {
    const ownerTopicId = subject?.researchGroup ? s.aspects.find(a => a.id === subject.ownerId)?.topicId : subject?.ownerId;
    const claim = body.centralClaimId && subject ? centralClaim(s, subject, body.centralClaimId) : undefined;
    if (!subject || ownerTopicId !== topicId || (body.centralClaimId && (!claim || claim.start > (body.through ?? Infinity)))) {
      return Response.json({ error: "Die Themenaussage muss aus diesem Gesprächsgegenstand stammen." }, { status: 400 });
    }
    const previous = contextAt(s, subject, body.through);
    const at = body.through ?? Math.max(previous?.at ?? 0, ...s.claims.filter(c => c.start <= (body.through ?? Infinity)).map(c => c.start));
    applyAndPublish(id, { type: "conversation_context", context: {
      ...subject, at, text: previous?.text ?? "", centralClaimId: claim?.id ?? null,
      current: previous?.current ?? false,
    } });
    return Response.json({ ok: true });
  }
  if (!Array.isArray(body?.claimIds) || !body.claimIds.every((x: unknown) => typeof x === "string")) {
    return Response.json({ error: "Aussagen für die Prüfung fehlen." }, { status: 400 });
  }
  return Response.json({ queued: enqueueTopic(id, topicId, new Set(body.claimIds), subject, body.through) });
}
