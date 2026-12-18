import { getSnapshot } from "@/lib/db";
import { enqueueCheck, noteClaim } from "@/lib/pipeline";
import { claudeReady } from "@/lib/settings";

export async function POST(req: Request, { params }: { params: Promise<{ id: string; claimId: string }> }) {
  const { id, claimId } = await params;
  const body = ((await req.json().catch(() => null)) ?? {}) as { note?: unknown; openOnly?: boolean; through?: number };
  const s = getSnapshot(id);
  const claim = s?.claims.find(c => c.id === claimId);
  if (!s || !claim) return Response.json({ error: "Aussage nicht gefunden" }, { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "In der Demo werden keine echten Prüfungen gestartet." }, { status: 400 });
  if (!claudeReady(undefined, "check", s.session.aiProfile)) return Response.json({ error: "Claude ist nicht erreichbar: Abo in den Einstellungen einschalten oder einen API-Key hinterlegen." }, { status: 400 });
  if (body.through !== undefined && (!Number.isFinite(body.through) || claim.start > body.through || body.through < 0)) {
    return Response.json({ error: "Diese Aussage liegt außerhalb der Wiedergabeposition." }, { status: 400 });
  }
  if (body.openOnly && claim.verdict !== "unchecked") return Response.json({ ok: true });
  // Einwand nur setzen, wenn einer mitgeschickt wurde; ein leerer Text löscht ihn
  if (typeof body.note === "string") noteClaim(id, claimId, body.note);
  enqueueCheck(id, claimId, { through: body.through });
  return Response.json({ ok: true });
}
