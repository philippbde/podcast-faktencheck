import { applyAndPublish, getSnapshot } from "@/lib/db";
import { discoveryNotes, formatTabContext } from "@/lib/context-discovery";
import { startResearch } from "@/lib/pipeline";
import { claudeReady } from "@/lib/settings";

/** Suchhinweis aus der Erweiterung; eigene Notizen und bestätigter Kontext bleiben erhalten. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s || s.session.source !== "live") return Response.json({ error: "Keine Live-Folge." }, { status: 404 });
  const hint = formatTabContext(await req.json().catch(() => null));
  if (!hint) return Response.json({ error: "Kein Tabtitel übermittelt." }, { status: 400 });
  // Aufnahmefenster und Hauptfenster können denselben Hinweis gleichzeitig liefern.
  // Nur der erste Hinweis darf nach einer erfolglosen Suche einen weiteren Versuch auslösen.
  if (s.session.tabContext || s.session.contextNotes || s.session.contextDossier) return Response.json({ ok: true });
  applyAndPublish(id, { type: "session_meta", patch: { tabContext: hint } });
  const session = { ...s.session, tabContext: hint };
  if (session.contextStatus === "needs_link") session.contextStatus = "";
  const notes = discoveryNotes({ ...s, session });
  if (notes && claudeReady(undefined, "Recherche", s.session.aiProfile)) startResearch(id, notes, true);
  return Response.json({ ok: true });
}
