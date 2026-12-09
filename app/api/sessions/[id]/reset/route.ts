import { deleteSession } from "@/lib/db";
import { DEMO_ID, seedDemo } from "@/lib/seed";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (id !== DEMO_ID) return new Response("Nur die Demo kann zurückgesetzt werden", { status: 400 });
  deleteSession(id);
  seedDemo(id);
  return Response.json({ ok: true });
}
