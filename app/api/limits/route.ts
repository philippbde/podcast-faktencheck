import { modelIds } from "@/lib/model-router";
import { limitsReport } from "@/lib/limits";

export const dynamic = "force-dynamic";

/** Aktuelle Rate-Limits (Anthropic) und Guthaben (Deepgram). */
export async function GET() {
  return Response.json(await limitsReport(modelIds));
}
