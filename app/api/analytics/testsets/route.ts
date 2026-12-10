import { db } from "@/lib/db";
import { freezeTestSet, listTestSets } from "@/lib/analytics";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ sets: listTestSets(db()) });
}

/** Eine Testmenge aus gespeicherten Folgen auswählen und einfrieren. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    name?: string; sessionIds?: string[]; maxSessions?: number; windowMinutes?: number; windowsPerSession?: number; seed?: string; note?: string;
  };
  try {
    const set = freezeTestSet(db(), {
      name: String(body.name ?? "").slice(0, 80),
      sessionIds: Array.isArray(body.sessionIds) ? body.sessionIds.map(String) : undefined,
      maxSessions: Number(body.maxSessions) || undefined,
      windowMinutes: Number(body.windowMinutes) || undefined,
      windowsPerSession: Number(body.windowsPerSession) || undefined,
      seed: body.seed ? String(body.seed) : undefined,
      note: body.note ? String(body.note).slice(0, 500) : undefined,
    });
    return Response.json(set);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
