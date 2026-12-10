import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Episoden werden einmal heruntergeladen und lokal gespeichert. Deepgram und der Player bekommen dieselbe Datei,
 * sonst spielt der Podcast-Anbieter bei jedem Abruf womöglich andere Werbung ein und Transkript und Ton
 * laufen auseinander. Die Datei wird mit der Folge gelöscht.
 */
const DIR = () => path.join(process.cwd(), "data", "audio");
const safe = (id: string) => id.replace(/[^\w-]/g, "");

export function episodeFile(id: string): { path: string; type: string; size: number } | null {
  const file = path.join(DIR(), `${safe(id)}.audio`);
  try {
    const st = fs.statSync(file);
    if (!st.size) return null;
    const type = fs.readFileSync(`${file}.type`, "utf8").trim() || "audio/mpeg";
    return { path: file, type, size: st.size };
  } catch {
    return null;
  }
}

export async function downloadEpisode(id: string, url: string, signal?: AbortSignal) {
  fs.mkdirSync(DIR(), { recursive: true });
  const file = path.join(DIR(), `${safe(id)}.audio`);
  const res = await fetch(url, { signal, redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (Macintosh) Podcast-Faktencheck" } });
  if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (${res.status})`);
  let type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!type.startsWith("audio/") && !type.startsWith("video/")) type = /\.m4a(\?|$)/i.test(res.url) ? "audio/mp4" : "audio/mpeg";
  const part = `${file}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), fs.createWriteStream(part), { signal });
    fs.writeFileSync(`${file}.type`, type);
    fs.renameSync(part, file);
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
  return episodeFile(id)!;
}

export function removeEpisodeFile(id: string) {
  const file = path.join(DIR(), `${safe(id)}.audio`);
  for (const f of [file, `${file}.type`, `${file}.part`]) fs.rmSync(f, { force: true });
}
