import { applyAndPublish, getSnapshot } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Sprecher umbenennen, mehrere Stimmen zu einer Person zusammenlegen oder einen KI-Vorschlag verwerfen. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSnapshot(id);
  if (!s) return new Response("Folge nicht gefunden", { status: 404 });
  const body = (await req.json()) as
    | { action: "rename"; id: string; name: string }
    | { action: "merge"; from: string[]; into: string }
    | { action: "dismiss_guess"; id: string };
  const known = new Set(s.speakers.map((x) => x.id));
  if (body.action === "rename") {
    if (!known.has(body.id)) return new Response("Unbekannter Sprecher", { status: 400 });
    const name = body.name.trim().slice(0, 60);
    applyAndPublish(id, { type: "rename_speaker", id: body.id, name });
  } else if (body.action === "merge") {
    const from = body.from.filter((x) => known.has(x) && x !== body.into);
    if (!known.has(body.into) || !from.length) return new Response("Ungültige Auswahl", { status: 400 });
    applyAndPublish(id, { type: "merge_speakers", from, into: body.into });
  } else if (body.action === "dismiss_guess") {
    if (!known.has(body.id)) return new Response("Unbekannter Sprecher", { status: 400 });
    applyAndPublish(id, { type: "speaker_guess", id: body.id, guess: "" });
  } else return new Response("Unbekannte Aktion", { status: 400 });
  return Response.json({ ok: true });
}
