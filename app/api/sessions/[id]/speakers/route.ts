import { applyAndPublish, getSnapshot } from "@/lib/db";

import { reassignSpeakers } from "@/lib/pipeline";
import { resolveSpeaker } from "@/lib/tree";

export const dynamic = "force-dynamic";

/** Sprecher umbenennen, mehrere Stimmen zu einer Person zusammenlegen oder einen KI-Vorschlag verwerfen. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return new Response("Folge nicht gefunden", { status: 404 });
  const body = (await req.json()) as
    | { action: "reassign" }
    | { action: "rename"; id: string; name: string }
    | { action: "merge"; from: string[]; into: string }
    | { action: "unmerge"; id: string }
    | { action: "dismiss_guess"; id: string }
    | { action: "assign_segment"; segmentId: string; speakerId: string | null }
    | { action: "segment_kind"; segmentId: string; kind: "clip" | "conversation"; quoted?: string | null };
  const known = new Set(s.speakers.map((x) => x.id));
  if (body.action === "reassign") {
    try { await reassignSpeakers(id); }
    catch (e) { return new Response(e instanceof Error ? e.message : "Zuordnung fehlgeschlagen", { status: 500 }); }
  } else if (body.action === "rename") {
    if (!known.has(body.id)) return new Response("Unbekannter Sprecher", { status: 400 });
    const name = body.name.trim().slice(0, 60);
    applyAndPublish(id, { type: "rename_speaker", id: body.id, name });
  } else if (body.action === "merge") {
    const from = body.from.filter((x) => known.has(x) && x !== body.into);
    if (!known.has(body.into) || !from.length) return new Response("Ungültige Auswahl", { status: 400 });
    applyAndPublish(id, { type: "merge_speakers", from, into: body.into });
  } else if (body.action === "unmerge") {
    if (!s.mergedSpeakers?.some((sp) => sp.id === body.id)) return new Response("Unbekannte Zuordnung", { status: 400 });
    applyAndPublish(id, { type: "unmerge_speaker", id: body.id });
  } else if (body.action === "dismiss_guess") {
    if (!known.has(body.id)) return new Response("Unbekannter Sprecher", { status: 400 });
    applyAndPublish(id, { type: "speaker_guess", id: body.id, guess: "" });
  } else if (body.action === "assign_segment") {
    const seg = s.segments.find((x) => x.id === body.segmentId);
    if (!seg) return new Response("Unbekannter Absatz", { status: 400 });
    if (body.speakerId !== null && !known.has(body.speakerId)) return new Response("Unbekannter Sprecher", { status: 400 });
    // Entspricht die Wahl der Erkennung, braucht es keine feste Zuordnung.
    const auto = body.speakerId !== null && resolveSpeaker(s, seg.sourceSpeakerId ?? seg.speakerId) === body.speakerId;
    applyAndPublish(id, { type: "set_segment_speaker", segmentId: seg.id, speakerId: auto ? null : body.speakerId });
  } else if (body.action === "segment_kind") {
    if (!s.segments.some((x) => x.id === body.segmentId) || !["clip", "conversation"].includes(body.kind)) return new Response("Ungültige Auswahl", { status: 400 });
    applyAndPublish(id, { type: "segment_kind", id: body.segmentId, kind: body.kind, quoted: body.quoted?.trim().slice(0, 80) || undefined });
  } else return new Response("Unbekannte Aktion", { status: 400 });
  return Response.json({ ok: true });
}
