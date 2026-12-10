import { db } from "@/lib/db";
import { addGoldLabel, goldLabels, LABEL_KINDS, type GoldLabel } from "@/lib/analytics";

export const dynamic = "force-dynamic";

/** Musterlösungen einer Testmenge (?set=…) bzw. die möglichen Label-Arten. */
export function GET(req: Request) {
  const set = new URL(req.url).searchParams.get("set");
  return Response.json({ kinds: LABEL_KINDS, labels: set ? goldLabels(db(), set) : [] });
}

/** Neue Musterlösung (append-only; eine Korrektur ist ein neues Label). */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Partial<GoldLabel>;
  try {
    const id = addGoldLabel(db(), {
      setId: String(body.setId ?? ""),
      itemId: String(body.itemId ?? ""),
      claimId: body.claimId ? String(body.claimId) : null,
      kind: body.kind as GoldLabel["kind"],
      value: body.value === undefined ? "" : String(body.value).slice(0, 2000),
      start: typeof body.start === "number" ? body.start : null,
      quote: body.quote ? String(body.quote).slice(0, 2000) : null,
      note: body.note ? String(body.note).slice(0, 2000) : "",
      author: body.author ? String(body.author).slice(0, 40) : undefined,
    });
    return Response.json({ id });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
