import { applyAndPublish, getSnapshot } from "@/lib/db";
import { startResearch } from "@/lib/pipeline";
import { claudeReady } from "@/lib/settings";

export const dynamic = "force-dynamic";

/**
 * Rechercheauftrag zur Folge: speichert die Notizen und lässt Claude daraus ein Kontext-Dossier recherchieren.
 * research: false speichert nur die Notizen (sie fließen trotzdem in Gliederung und Prüfung ein).
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return new Response("Folge nicht gefunden", { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "In der Demo nicht verfügbar." }, { status: 400 });
  const b = (await req.json()) as { notes?: string; research?: boolean };
  const notes = (b.notes ?? "").trim().slice(0, 12000);
  if (b.research === false || !notes) {
    applyAndPublish(id, { type: "session_meta", patch: { contextNotes: notes } });
    return Response.json({ ok: true });
  }
  if (!claudeReady(undefined, "Recherche", s.session.aiProfile)) return Response.json({ error: "Claude ist nicht erreichbar: Abo in den Einstellungen einschalten oder einen API-Key hinterlegen." }, { status: 400 });
  if (s.session.contextStatus === "running") return Response.json({ error: "Die Recherche läuft bereits." }, { status: 409 });
  startResearch(id, notes);
  return Response.json({ ok: true });
}
