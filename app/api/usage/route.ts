import { sessionUsage, usageReport } from "@/lib/db";
import { THROTTLE_CLAUDE_USD } from "@/lib/pipeline";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  const sid = new URL(req.url).searchParams.get("session");
  return Response.json({ ...usageReport(), current: sid ? sessionUsage(sid) : null, throttleUsd: THROTTLE_CLAUDE_USD });
}
