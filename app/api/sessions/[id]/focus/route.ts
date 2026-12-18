import { applyUserOp, getSnapshot } from "@/lib/db";
import { reweighSession } from "@/lib/pipeline";
import { claudeReady } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** Fokus des Hörers: speichern und die Gewichtung (wesentlich oder Beiwerk) daran anpassen. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return Response.json({ error: "Folge nicht gefunden." }, { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "In der Demo nicht verfügbar." }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) as { focus?: unknown };
  const focus = typeof body.focus === "string" ? body.focus.trim().slice(0, 600) : "";
  if (focus === (s.session.focus ?? "")) return Response.json({ ok: true });
  applyUserOp(id, { type: "session_meta", patch: { focus } });
  if (claudeReady(undefined, "Gewichtung", s.session.aiProfile)) void reweighSession(id);
  return Response.json({ ok: true });
}
