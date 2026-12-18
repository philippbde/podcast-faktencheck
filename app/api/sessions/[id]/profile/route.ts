import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const name = (await req.json().catch(() => null))?.name;
  const profile = getSettings().profiles?.find(p => p.name === name);
  if (!profile && name !== "") return Response.json({ error: "Profil nicht gefunden." }, { status: 400 });
  const result = db().prepare("UPDATE sessions SET ai_profile=? WHERE id=? AND source <> 'demo'")
    .run(profile ? JSON.stringify(profile) : null, id);
  return Response.json({ ok: !!result.changes }, { status: result.changes ? 200 : 404 });
}
