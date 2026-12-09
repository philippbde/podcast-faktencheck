import { getSnapshot } from "@/lib/db";
import { undoThrottle } from "@/lib/pipeline";

/** Kostenbremse dieser Folge zurücknehmen. Ausgelassene Checks werden nachgeholt. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!getSnapshot(id)) return Response.json({ error: "Folge nicht gefunden" }, { status: 404 });
  const queued = undoThrottle(id);
  return Response.json({ ok: true, queued });
}
