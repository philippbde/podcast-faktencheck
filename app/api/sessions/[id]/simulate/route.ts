import { applyAndPublish, getSnapshot } from "@/lib/db";
import { newId } from "@/lib/tree";
import type { Op } from "@/lib/types";

/** Spielt in der Demo ein paar Live-Ereignisse ab: neuer Fakt, Prüfergebnis, Umbenennung, Zusammenlegung. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s || s.session.source !== "demo") return new Response("Nur in der Demo verfügbar", { status: 400 });

  const energy = s.topics.find((t) => t.title.startsWith("Energie"));
  const verkehr = s.topics.find((t) => t.title.startsWith("Verkehr"));
  const aspect = s.aspects.find((a) => a.topicId === energy?.id);
  const speaker = s.speakers[0];
  const lastEnd = Math.max(...s.segments.map((x) => x.end), 0);
  const segId = newId("seg");
  const claimId = newId("c");
  const tmpTopic = newId("t");
  const tmpAspect = newId("a");
  const claim2 = newId("c");
  const seg2 = newId("seg");
  const quote = "Übrigens: Der Netzausbau kostet bis 2045 über 300 Milliarden Euro.";
  const quote2 = "Die Netzentgelte machen inzwischen ein Viertel des Strompreises aus.";

  const steps: [number, Op][] = [
    [0, { type: "session_meta", patch: { status: "running", progress: "Live-Simulation läuft …" } }],
    [0, { type: "add_segment", segment: { id: segId, speakerId: speaker.id, start: lastEnd + 5, end: lastEnd + 12, text: quote } }],
    [300, { type: "add_claim", claim: { id: claimId, aspectId: aspect!.id, text: "Der Stromnetzausbau kostet bis 2045 über 300 Mrd. Euro.", quote, speakerId: speaker.id, start: lastEnd + 5, segmentId: segId, type: "statistic", checkworthiness: 0.8, verdict: "pending", confidence: null, reasoning: "", finding: "", sources: [], checkedAt: null, position: 1000 } }],
    [2500, { type: "add_topic", topic: { id: tmpTopic, title: "Netze", summary: "Kosten des Netzausbaus.", position: s.topics.length } }],
    [2700, { type: "add_aspect", aspect: { id: tmpAspect, topicId: tmpTopic, title: "Netzentgelte", summary: "Anteil der Netzentgelte am Strompreis.", position: 0 } }],
    [2900, { type: "add_segment", segment: { id: seg2, speakerId: speaker.id, start: lastEnd + 15, end: lastEnd + 22, text: quote2 } }],
    [3000, { type: "add_claim", claim: { id: claim2, aspectId: tmpAspect, text: "Netzentgelte machen rund ein Viertel des Strompreises aus.", quote: quote2, speakerId: speaker.id, start: lastEnd + 15, segmentId: seg2, type: "statistic", checkworthiness: 0.75, verdict: "pending", confidence: null, reasoning: "", finding: "", sources: [], checkedAt: null, position: 1001 } }],
    [5000, { type: "set_check", claimId, verdict: "true", confidence: 0.7, finding: "Bis 2045 sind laut Netzentwicklungsplan über 300 Mrd. Euro Investitionen eingeplant.", reasoning: "Die Übertragungs- und Verteilnetzbetreiber rechnen in ihren Netzentwicklungsplänen mit Investitionen in dieser Größenordnung bis 2045. (Demo-Ergebnis, nicht live geprüft.)", sources: [{ title: "Netzentwicklungsplan Strom", url: "https://www.netzentwicklungsplan.de" }], checkedAt: new Date().toISOString() }],
    [7000, { type: "rename", kind: "topic", id: verkehr!.id, title: "Verkehr & Mobilität" }],
    [9000, { type: "merge_topics", from: tmpTopic, into: energy!.id }],
    [11000, { type: "set_check", claimId: claim2, verdict: "true", confidence: 0.75, finding: "Netzentgelte machen gut ein Viertel des Haushaltsstrompreises aus.", reasoning: "Laut BDEW lag der Anteil der Netzentgelte zuletzt bei gut einem Viertel des Haushaltsstrompreises. (Demo-Ergebnis, nicht live geprüft.)", sources: [{ title: "BDEW Strompreisanalyse", url: "https://www.bdew.de" }], checkedAt: new Date().toISOString() }],
    [16000, { type: "session_meta", patch: { status: "done", progress: "" } }],
  ];
  for (const [ms, op] of steps) setTimeout(() => applyAndPublish(id, op), ms);
  return Response.json({ ok: true, steps: steps.length });
}
