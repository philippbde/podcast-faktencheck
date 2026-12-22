import { z } from "zod";
import { getSnapshot } from "@/lib/db";
import { grantLiveToken } from "@/lib/deepgram";
import { openLiveRelay } from "@/lib/live-relay";
import { endLive, liveHeartbeat, receiveLiveBatch } from "@/lib/pipeline";

export const runtime = "nodejs";

const run = z.uuid();
const word = z.object({
  word: z.string().min(1).max(500),
  // Deepgram liefert teils eine leere formatierte Variante. Dann gilt das Rohwort.
  punctuated_word: z.string().max(500).optional().transform((text) => text?.trim() || undefined),
  start: z.number().min(0).max(86400),
  end: z.number().min(0).max(86400),
  speaker: z.number().int().min(0).max(1000).optional(),
  language: z.string().max(20).optional(),
}).refine((w) => w.end >= w.start);

const message = z.discriminatedUnion("action", [
  z.object({ action: z.literal("token") }),
  z.object({ action: z.literal("end") }),
  z.object({ action: z.literal("heartbeat"), run, text: z.string().max(2000), speaker: z.number().int().min(0).max(1000).nullable() }),
  z.object({
    action: z.literal("batch"), run, seq: z.number().int().min(0),
    words: z.array(word).max(2000), flush: z.boolean(), duration: z.number().min(0).max(86400).optional(),
  }),
]);

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (req.headers.get("sec-fetch-site") === "cross-site") return new Response(null, { status: 403 });
  if (getSnapshot(id)?.session.source !== "live") return Response.json({ error: "Diese Folge kann keinen Tab-Ton empfangen." }, { status: 404 });
  const result = message.safeParse(await req.json().catch(() => null));
  if (!result.success) {
    const field = result.error.issues[0].path.join(".");
    return Response.json({ error: field ? `Ungültige Live-Nachricht (Feld ${field}).` : "Ungültige Live-Nachricht." }, { status: 400 });
  }
  const body = result.data;
  if (body.action === "token") {
    try {
      const grant = await grantLiveToken(req.signal);
      const headers = { "Cache-Control": "no-store" };
      if (grant) return Response.json(grant, { headers });
      const origin = req.headers.get("origin") ?? "";
      const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin);
      if (!local || new URL(origin).host !== req.headers.get("host")) {
        throw new Error("Für den direkten Deepgram-Zugang braucht der API-Key mindestens die Projektrolle Member. Das lokale Relay ist über localhost verfügbar.");
      }
      return Response.json(await openLiveRelay(origin, req.signal), { headers });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
    }
  }
  if (body.action === "batch") receiveLiveBatch(id, body);
  else if (body.action === "heartbeat") liveHeartbeat(id, body.run, body.text, body.speaker);
  else endLive(id);
  return Response.json({ ok: true });
}
