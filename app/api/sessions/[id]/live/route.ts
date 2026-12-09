import { getSnapshot } from "@/lib/db";
import { endLive, startLive, stopLive } from "@/lib/pipeline";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { action } = (await req.json()) as { action: "start" | "stop" | "end" };
  if (getSnapshot(id)?.session.source !== "live") return new Response("Keine Live-Session", { status: 400 });
  try {
    if (action === "start") startLive(id);
    else if (action === "end") endLive(id);
    else stopLive(id);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
