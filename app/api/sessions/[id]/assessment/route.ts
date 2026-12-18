import { getSnapshot } from "@/lib/db";
import { assessSubject, scheduleAssessments } from "@/lib/pipeline";
import { friendlyError } from "@/lib/claude";
import { claudeReady } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** Ordnet ein Gesprächsthema sofort (neu) ein. Antwortet, wenn es fertig ist. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return Response.json({ error: "Folge nicht gefunden." }, { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "In der Demo nicht verfügbar." }, { status: 400 });
  if (!claudeReady(undefined, "Einordnung", s.session.aiProfile)) return Response.json({ error: "Claude ist nicht erreichbar: Abo in den Einstellungen einschalten oder einen API-Key hinterlegen." }, { status: 400 });
  const body = await req.json().catch(() => null);
  const subject = body?.subject;
  if (!subject || typeof subject.ownerId !== "string" || !(subject.researchGroup === null || typeof subject.researchGroup === "string")) {
    return Response.json({ error: "Ungültiger Gesprächsstrang." }, { status: 400 });
  }
  try {
    const through = Number.isFinite(body.through) && body.through >= 0 ? body.through : undefined;
    await assessSubject(id, { ownerId: subject.ownerId, researchGroup: subject.researchGroup || null }, through);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: friendlyError(e) }, { status: 400 });
  } finally {
    scheduleAssessments(id);
  }
}
