import { getSnapshot } from "@/lib/db";
import { aspectsOf, claimsOfAspect as allClaimsOfAspect, findingOf, fmtTime, speakerName, topicsSorted, VERDICT_LABEL } from "@/lib/tree";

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

  // ?only=problems: nur falsche, irreführende und teilweise richtige Aussagen, ohne leere Themen
  const onlyProblems = new URL(req.url).searchParams.get("only") === "problems";
  const claimsOfAspect = (aspectId: string) => allClaimsOfAspect(s, aspectId).filter((c) => !onlyProblems || ["false", "misleading", "partly"].includes(c.verdict));

  const L: string[] = [`# ${s.session.title}`, "", s.session.summary, ""];
  for (const t of topicsSorted(s)) {
    const aspects = aspectsOf(s, t.id).filter((a) => claimsOfAspect(a.id).length || !onlyProblems);
    if (!aspects.length) continue;
    L.push(`## ${t.title}`, "", t.summary, "");
    for (const a of aspects) {
      L.push(`### ${a.title}`, "");
      for (const c of claimsOfAspect(a.id)) {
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
