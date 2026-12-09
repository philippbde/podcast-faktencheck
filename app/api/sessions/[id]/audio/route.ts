import { pushLiveAudio } from "@/lib/pipeline";

export const runtime = "nodejs";

/** Nimmt ein Stück Tab-Audio (WebM/Opus) aus dem Browser entgegen. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    pushLiveAudio(id, await req.arrayBuffer());
    return new Response(null, { status: 204 });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 409 });
  }
}
