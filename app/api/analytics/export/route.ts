import { db } from "@/lib/db";
import { exportRows, filterFromParams, toCsv, type ExportKind } from "@/lib/analytics";

export const dynamic = "force-dynamic";

const KINDS: ExportKind[] = ["calls", "parts", "events", "labels", "testsets"];

/** Rohprotokolle zum externen Auswerten: ?kind=calls|parts|events|labels|testsets&format=json|csv plus Filter. */
export function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const kind = (params.get("kind") ?? "calls") as ExportKind;
  if (!KINDS.includes(kind)) return new Response("Unbekannte Art", { status: 400 });
  const rows = exportRows(db(), kind, filterFromParams(params));
  const day = new Date().toISOString().slice(0, 10);
  if (params.get("format") === "csv") {
    return new Response(toCsv(rows), {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="faktencheck-${kind}-${day}.csv"` },
    });
  }
  return new Response(JSON.stringify(rows, null, 1), {
    headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="faktencheck-${kind}-${day}.json"` },
  });
}
