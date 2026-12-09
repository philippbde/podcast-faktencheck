import { setPlayhead } from "@/lib/pipeline";

/** Mitlauf-Modus: aktuelle Player-Position. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { t } = (await req.json()) as { t: number };
  if (Number.isFinite(t)) setPlayhead(id, t);
  return new Response(null, { status: 204 });
}
