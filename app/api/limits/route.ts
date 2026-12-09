import { MODEL_CHECK_FAST, MODEL_CHECK_THOROUGH, MODEL_STRUCTURE } from "@/lib/claude";
import { limitsReport } from "@/lib/limits";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

/** Aktuelle Rate-Limits (Anthropic) und Guthaben (Deepgram). */
export async function GET() {
  const check = getSettings().checkQuality === "thorough" ? MODEL_CHECK_THOROUGH : MODEL_CHECK_FAST;
  return Response.json(await limitsReport([MODEL_STRUCTURE, check]));
}
