import { db } from "@/lib/db";
import { analyticsOptions, analyticsReport, filterFromParams } from "@/lib/analytics";

export const dynamic = "force-dynamic";

/** Kennzahlen für die Analytics-Ansicht. Filter als Query-Parameter (from, to, sessionId, mode, model, route, config, version, stage). */
export function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const d = db();
  return Response.json({ report: analyticsReport(d, filterFromParams(params)), options: params.get("options") === "0" ? null : analyticsOptions(d) });
}
