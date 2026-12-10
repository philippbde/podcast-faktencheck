import { getSnapshot } from "@/lib/db";
import { recoverStale } from "@/lib/pipeline";
import { subscribe, subscribeResync } from "@/lib/bus";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  recoverStale(id);
  const snap = getSnapshot(id);
  if (!snap) return new Response("Session nicht gefunden", { status: 404 });

  const enc = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(ctrl) {
      const send = (event: string, data: unknown) => {
        try {
          ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };
      send("snapshot", snap);
      const unsub = subscribe(id, (op) => send("op", op));
      const unsync = subscribeResync(id, () => send("snapshot", getSnapshot(id)));
      const ping = setInterval(() => send("ping", Date.now()), 25000);
      cleanup = () => {
        unsub();
        unsync();
        clearInterval(ping);
      };
      req.signal.addEventListener("abort", () => {
        cleanup();
        try { ctrl.close(); } catch {}
      });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" },
  });
}
