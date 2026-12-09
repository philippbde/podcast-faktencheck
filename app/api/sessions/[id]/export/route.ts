import { getSnapshot } from "@/lib/db";
import { aspectsOf, claimsOfAspect, findingOf, fmtTime, speakerName, topicsSorted, VERDICT_LABEL } from "@/lib/tree";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return new Response("Session nicht gefunden", { status: 404 });
  const format = new URL(req.url).searchParams.get("format") ?? "md";
  const slug = s.session.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").toLowerCase();

  if (format === "json") {
    return new Response(JSON.stringify(s, null, 2), {
      headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="${slug}.json"` },
    });
  }

  const L: string[] = [`# ${s.session.title}`, "", s.session.summary, ""];
  for (const t of topicsSorted(s)) {
    L.push(`## ${t.title}`, "", t.summary, "");
    for (const a of aspectsOf(s, t.id)) {
      L.push(`### ${a.title}`, "");
      for (const c of claimsOfAspect(s, a.id)) {
        const f = findingOf(c);
        L.push(f ? `- **${VERDICT_LABEL[c.verdict]}: ${f}**` : `- **${VERDICT_LABEL[c.verdict]}** – ${c.text}`);
        if (f) L.push(`  Behauptet: ${c.text}`);
        L.push(`  _(${speakerName(s, c.speakerId)}, ${fmtTime(c.start)})_`);
        L.push(`  > ${c.quote}`);
        if (c.reasoning) L.push(`  ${c.reasoning}`);
        for (const src of c.sources) L.push(`  - [${src.title}](${src.url})`);
      }
      L.push("");
    }
  }
  return new Response(L.join("\n"), {
    headers: { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="${slug}.md"` },
  });
}
