import { getSnapshot } from "@/lib/db";
import { enqueueCheck, enqueueGroup, noteClaim } from "@/lib/pipeline";
import { claudeReady } from "@/lib/settings";

export async function POST(req: Request, { params }: { params: Promise<{ id: string; claimId: string }> }) {
  const { id, claimId } = await params;
  const body = (await req.json().catch(() => ({}))) as { note?: unknown; group?: boolean };
  const s = getSnapshot(id);
  if (!s?.claims.some((c) => c.id === claimId)) return Response.json({ error: "Fakt nicht gefunden" }, { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "In der Demo werden keine echten Prüfungen gestartet." }, { status: 400 });
  if (!claudeReady()) return Response.json({ error: "Claude ist nicht erreichbar: Abo in den Einstellungen einschalten oder einen API-Key hinterlegen." }, { status: 400 });
  // Einwand nur setzen, wenn einer mitgeschickt wurde; ein leerer Text löscht ihn
  if (typeof body.note === "string") noteClaim(id, claimId, body.note);
  if (body.group) enqueueGroup(id, claimId);
  else enqueueCheck(id, claimId);
  return Response.json({ ok: true });
}
