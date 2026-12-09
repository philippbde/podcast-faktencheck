export const dynamic = "force-dynamic";

export interface FeedEpisode {
  title: string;
  audioUrl: string;
  date: string | null;
  duration: string | null;
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decode(m[1]) : null;
};

/** Nimmt einen RSS-Feed oder direkten Audio-Link entgegen und liefert die Folgen. */
export async function POST(req: Request) {
  const { url } = (await req.json()) as { url: string };
  let u: URL;
  try {
    u = new URL(url.trim());
    if (!/^https?:$/.test(u.protocol)) throw new Error();
  } catch {
    return Response.json({ error: "Das sieht nicht nach einer Web-Adresse aus." }, { status: 400 });
  }
  if (/\.(mp3|m4a|aac|ogg|opus|wav|flac|mp4)(\?|$)/i.test(u.pathname)) {
    return Response.json({ kind: "audio", title: decodeURIComponent(u.pathname.split("/").pop() ?? "Episode"), audioUrl: u.href });
  }
  let res: Response;
  try {
    res = await fetch(u, { headers: { "User-Agent": "podcast-faktencheck/0.1", Accept: "application/rss+xml, application/xml, text/xml, */*" }, signal: AbortSignal.timeout(15000) });
  } catch {
    return Response.json({ error: "Die Adresse ist nicht erreichbar." }, { status: 400 });
  }
  const type = res.headers.get("content-type") ?? "";
  if (type.startsWith("audio/") || type.startsWith("video/")) {
    res.body?.cancel();
    return Response.json({ kind: "audio", title: decodeURIComponent(u.pathname.split("/").pop() ?? "Episode"), audioUrl: res.url || u.href });
  }
  const xml = await res.text();
  if (!/<rss|<feed/i.test(xml.slice(0, 2000))) {
    return Response.json({ error: "Hier wurde weder ein RSS-Feed noch eine Audiodatei gefunden. Tipp: Den Feed findest du z. B. über podcastindex.org oder in Apple Podcasts unter „Feed kopieren“." }, { status: 400 });
  }
  const channelTitle = tag(xml.split(/<item[\s>]/i)[0], "title") ?? "Podcast";
  const episodes: FeedEpisode[] = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const item = m[0];
    const enc = item.match(/<enclosure[^>]*url=["']([^"']+)["']/i);
    if (!enc) continue;
    episodes.push({
      title: tag(item, "title") ?? "Ohne Titel",
      audioUrl: decode(enc[1]),
      date: tag(item, "pubDate"),
      duration: tag(item, "itunes:duration"),
    });
    if (episodes.length >= 50) break;
  }
  return Response.json({ kind: "feed", title: channelTitle, episodes });
}
