export const dynamic = "force-dynamic";

export interface FeedEpisode {
  title: string;
  audioUrl: string;
  link: string | null;
  date: string | null;
  duration: string | null;
  description: string;
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (entity, value: string) => {
      const code = value[0].toLowerCase() === "x" ? parseInt(value.slice(1), 16) : Number(value);
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
    .trim();
const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decode(m[1]) : null;
};

const webUrl = (value: string, base?: string) => {
  try {
    const url = new URL(value, base);
    if (/^https?:$/.test(url.protocol)) return url;
  } catch { /* Kein gültiger Link. */ }
  return null;
};

const appleId = (url: URL) => /^(podcasts|itunes)\.apple\.com$/i.test(url.hostname)
  ? url.pathname.match(/\/id(\d+)(?:\/|$)/)?.[1] ?? url.searchParams.get("id")?.match(/^\d+$/)?.[0]
  : undefined;

function pageKey(url: URL) {
  const normalized = new URL(url);
  normalized.hash = "";
  normalized.pathname = normalized.pathname.replace(/\/+$/, "") || "/";
  for (const key of [...normalized.searchParams.keys()]) {
    if (/^utm_|^(fbclid|gclid)$/i.test(key)) normalized.searchParams.delete(key);
  }
  normalized.searchParams.sort();
  return normalized.href;
}

/** Nur Feed-Verweise und Apple-Links verfolgen, keine beliebigen Webseiten crawlen. */
function discover(html: string, base: string) {
  const feeds: URL[] = [], apple: URL[] = [];
  for (const match of html.matchAll(/<(?:a|link)\b[^>]*>/gi)) {
    const attrs: Record<string, string> = {};
    for (const attr of match[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs[attr[1].toLowerCase()] = decode(attr[2] ?? attr[3] ?? attr[4]);
    }
    const url = attrs.href && webUrl(attrs.href, base);
    if (!url) continue;
    if (appleId(url)) apple.push(url);
    else if (/application\/(?:rss|atom)\+xml/i.test(attrs.type ?? "")) feeds.push(url);
  }
  // Apple liefert den Podcast-Feed; ein RSS-Verweis kann auch ein Blog-Feed sein.
  return [...apple, ...feeds];
}

async function resolve(u: URL, visited: Set<string>, signal: AbortSignal, depth = 0, pages = new Set<string>()): Promise<Response | null> {
  if (depth > 3 || visited.size >= 8 || visited.has(u.href)) return null;
  visited.add(u.href);
  if (/\.(mp3|m4a|aac|ogg|opus|wav|flac|mp4)(\?|$)/i.test(u.pathname)) {
    return Response.json({ kind: "audio", title: decodeURIComponent(u.pathname.split("/").pop() ?? "Episode"), audioUrl: u.href });
  }
  let res: Response;
  try {
    const id = appleId(u);
    if (id) {
      const lookup = new URL("https://itunes.apple.com/lookup");
      lookup.searchParams.set("id", id);
      lookup.searchParams.set("entity", "podcast");
      const country = u.pathname.split("/")[1];
      if (/^[a-z]{2}$/i.test(country)) lookup.searchParams.set("country", country);
      const response = await fetch(lookup, { signal });
      if (!response.ok) return null;
      const data = await response.json() as { results?: { collectionId?: number; feedUrl?: string }[] };
      const feed = data.results?.find(result => String(result.collectionId) === id)?.feedUrl;
      const feedUrl = feed && webUrl(feed);
      return feedUrl ? await resolve(feedUrl, visited, signal, depth + 1, pages) : null;
    }
    res = await fetch(u, { headers: { "User-Agent": "podcast-faktencheck/0.1", Accept: "application/rss+xml, application/xml, text/xml, text/html, */*" }, signal });
    if (!res.ok) return null;
  } catch {
    return null;
  }
  const type = res.headers.get("content-type") ?? "";
  if (type.startsWith("audio/") || type.startsWith("video/")) {
    res.body?.cancel();
    return Response.json({ kind: "audio", title: decodeURIComponent(u.pathname.split("/").pop() ?? "Episode"), audioUrl: res.url || u.href });
  }
  const xml = await res.text();
  if (!/<rss|<feed/i.test(xml.slice(0, 2000))) {
    pages.add(pageKey(u));
    pages.add(pageKey(new URL(res.url || u.href)));
    for (const candidate of discover(xml, res.url || u.href)) {
      try {
        const found = await resolve(candidate, visited, signal, depth + 1, pages);
        if (found) return found;
      } catch { /* Nächsten Verweis versuchen, wenn ein Anbieter ausfällt. */ }
    }
    return null;
  }
  const channelTitle = tag(xml.split(/<item[\s>]/i)[0], "title") ?? "Podcast";
  const episodes: FeedEpisode[] = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const item = m[0];
    const enc = item.match(/<enclosure[^>]*url=["']([^"']+)["']/i);
    if (!enc) continue;
    const link = tag(item, "link");
    const episode: FeedEpisode = {
      title: tag(item, "title") ?? "Ohne Titel",
      audioUrl: decode(enc[1]),
      link: link ? webUrl(link, res.url || u.href)?.href ?? null : null,
      date: tag(item, "pubDate"),
      description: (tag(item, "description") || tag(item, "itunes:summary") || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1800),
      duration: tag(item, "itunes:duration"),
    };
    // Eine Episodenseite ist bereits eine Auswahl, auch bei älteren Folgen im Feed.
    if (episode.link && pages.has(pageKey(new URL(episode.link)))) {
      return Response.json({ kind: "audio", title: `${channelTitle}: ${episode.title}`, audioUrl: episode.audioUrl, sourceUrl: episode.link, date: episode.date, description: episode.description });
    }
    if (episodes.length < 50) episodes.push(episode);
  }
  return episodes.length || depth === 0 ? Response.json({ kind: "feed", title: channelTitle, episodes }) : null;
}

/** Akzeptiert auch Webseiten und Apple Podcasts und findet deren Podcast-Feed. */
export async function POST(req: Request) {
  let url: unknown;
  try { ({ url } = await req.json()); } catch { /* Ungültige Eingabe. */ }
  const u = typeof url === "string" && webUrl(url.trim());
  if (!u) return Response.json({ error: "Das sieht nicht nach einer Web-Adresse aus." }, { status: 400 });
  try {
    const found = await resolve(u, new Set(), AbortSignal.timeout(20000));
    if (found) return found;
  } catch { /* Auch Timeouts und fehlerhafte Anbieter-Antworten als Ladefehler anzeigen. */ }
  return Response.json({ error: "Kein Podcast-Feed oder Audio gefunden. Auch RSS-Verweise und Apple-Podcasts-Links auf der Webseite wurden geprüft. Bitte versuche einen direkten RSS-, Apple-Podcasts- oder Audio-Link." }, { status: 400 });
}
