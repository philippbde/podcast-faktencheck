import { debugInfo } from "@/lib/pipeline";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const info = debugInfo(id);
  return info ? Response.json(info) : Response.json({ error: "Folge nicht gefunden" }, { status: 404 });
}
