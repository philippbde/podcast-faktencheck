import fs from "node:fs";
import { Readable } from "node:stream";
import { episodeFile } from "@/lib/episodefile";

export const dynamic = "force-dynamic";

/** Lokal gespeicherte Episode für den Player, mit Range-Anfragen zum Spulen. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const f = episodeFile(id);
  if (!f) return new Response("Keine lokale Datei.", { status: 404 });
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") ?? "");
  const base = { "Content-Type": f.type, "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
  if (!range || (!range[1] && !range[2])) {
    const body = Readable.toWeb(fs.createReadStream(f.path)) as ReadableStream;
    return new Response(body, { headers: { ...base, "Content-Length": String(f.size) } });
  }
  let start = range[1] ? Number(range[1]) : Math.max(0, f.size - Number(range[2]));
  let end = range[1] && range[2] ? Number(range[2]) : f.size - 1;
  end = Math.min(end, f.size - 1);
  if (start > end || start >= f.size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${f.size}` } });
  start = Math.max(0, start);
  const body = Readable.toWeb(fs.createReadStream(f.path, { start, end })) as ReadableStream;
  return new Response(body, { status: 206, headers: { ...base, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${f.size}` } });
}
