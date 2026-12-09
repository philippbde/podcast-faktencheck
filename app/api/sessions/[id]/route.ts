import { deleteSession, getSnapshot } from "@/lib/db";
import { cancelSession } from "@/lib/pipeline";

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return new Response(null, { status: 404 });
  if (s.session.source === "demo") return Response.json({ error: "Die Demo kann nur zurückgesetzt werden." }, { status: 400 });
  cancelSession(id);
  deleteSession(id);
  return new Response(null, { status: 204 });
}
