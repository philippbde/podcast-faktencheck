import { getSnapshot } from "@/lib/db";
import { makeOverview } from "@/lib/pipeline";
import { friendlyError } from "@/lib/claude";
import { claudeReady } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** Schreibt Zusammenfassung und Erkenntnisse der Folge. Antwortet, wenn es fertig ist. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return Response.json({ error: "Folge nicht gefunden." }, { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "In der Demo nicht verfügbar." }, { status: 400 });
  if (!claudeReady(undefined, "Übersicht", s.session.aiProfile)) return Response.json({ error: "Claude ist nicht erreichbar: Abo in den Einstellungen einschalten oder einen API-Key hinterlegen." }, { status: 400 });
  try {
    await makeOverview(id);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: friendlyError(e) }, { status: 400 });
  }
}
