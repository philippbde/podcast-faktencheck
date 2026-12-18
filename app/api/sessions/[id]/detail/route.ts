import { getSnapshot } from "@/lib/db";
import { detailOutline } from "@/lib/pipeline";
import { friendlyError } from "@/lib/claude";
import { claudeReady } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** Auftrag des Nutzers: Thema, Unterthema oder die ganze Folge genauer gliedern. Antwortet, wenn es fertig ist. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return Response.json({ error: "Folge nicht gefunden." }, { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "In der Demo nicht verfügbar." }, { status: 400 });
  if (!claudeReady(undefined, "Kontrollgang", s.session.aiProfile)) return Response.json({ error: "Claude ist nicht erreichbar: Abo in den Einstellungen einschalten oder einen API-Key hinterlegen." }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) as { topicId?: unknown; aspectId?: unknown; wish?: unknown; through?: unknown; mode?: unknown };
  const scope = {
    topicId: typeof body.topicId === "string" ? body.topicId : undefined,
    aspectId: typeof body.aspectId === "string" ? body.aspectId : undefined,
  };
  const wish = typeof body.wish === "string" ? body.wish.trim().slice(0, 600) : "";
  const through = typeof body.through === "number" && body.through >= 0 ? body.through : undefined;
  try {
    return Response.json({ ok: true, ...(await detailOutline(id, scope, wish, through, body.mode === "tidy" || body.mode === "review" ? body.mode : "finer")) });
  } catch (e) {
    return Response.json({ error: friendlyError(e) }, { status: 400 });
  }
}
