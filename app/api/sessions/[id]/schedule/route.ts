import { outlineNow, refreshSchedule } from "@/lib/pipeline";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const info = refreshSchedule(id);
  return info ? Response.json(info) : Response.json({ error: "Folge nicht gefunden" }, { status: 404 });
}

/** Kringel am aktuellen Thema angeklickt: sofort gliedern. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = outlineNow(id);
  return result.started ? Response.json({ ok: true }) : Response.json({ error: result.reason }, { status: 409 });
}
