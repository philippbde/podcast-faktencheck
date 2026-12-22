import { cliAuthStatus } from "@/lib/claude-cli";
import { profileSchema, routingSchema } from "@/lib/model-router";
import { LUNA } from "@/lib/models";
import { getSettings, openaiKey, saveSettings } from "@/lib/settings";

export async function PUT(request: Request) {
  const parsed = routingSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bitte prüfe Modell, Ersatzmodell, Zeitlimit und Kostenfreigabe." }, { status: 400 });
  const targets = Object.values(parsed.data.routes).flatMap(r => r?.fallback ? [r, r.fallback] : [r]);
  if (targets.some(t => t?.model === LUNA) && !openaiKey())
    return Response.json({ error: "Bitte hinterlege zuerst einen OpenAI-Key in den Einstellungen." }, { status: 400 });
  if (targets.some(t => t?.model.startsWith("gemini")) && !process.env.GEMINI_API_KEY)
    return Response.json({ error: "GEMINI_API_KEY fehlt in .env.local." }, { status: 400 });
  if (targets.some(t => t?.via === "API" && t.model.startsWith("claude")) && !getSettings().anthropicKey) {
    return Response.json({ error: "Bitte hinterlege zuerst einen Anthropic-Key unter Claude-Zugang." }, { status: 400 });
  }
  if (targets.some(t => t?.model === "codex")) {
    try {
      await (await import("@/lib/codex-cli")).checkCodexLogin(request.signal);
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "Codex nicht verfügbar." }, { status: 400 });
    }
  }
  if (targets.some(t => t?.via === "Abo" && t.model.startsWith("claude-"))) {
    const auth = await cliAuthStatus();
    if (!auth.ok) return Response.json({ error: auth.error ?? "Claude-Abo nicht verfügbar." }, { status: 400 });
  }
  const name = new URL(request.url).searchParams.get("profile");
  if (name !== null) {
    const st = getSettings();
    const profile = profileSchema.safeParse({ name, routing: parsed.data, checkQuality: st.checkQuality,
      useSubscription: st.useSubscription, useSubscriptionAux: st.useSubscriptionAux ?? st.useSubscription,
      subscriptionApiFallback: st.subscriptionApiFallback });
    if (!profile.success || st.profiles?.some(p => p.name === name.trim()))
      return Response.json({ error: "Bitte einen neuen Profilnamen wählen." }, { status: 400 });
    saveSettings({ profiles: [...(st.profiles ?? []), profile.data] });
  } else saveSettings({ routing: parsed.data });
  return Response.json(parsed.data);
}

export async function DELETE(request: Request) {
  const name = new URL(request.url).searchParams.get("profile");
  const profiles = getSettings().profiles ?? [];
  if (!profiles.some(p => p.name === name)) return Response.json({}, { status: 404 });
  saveSettings({ profiles: profiles.filter(p => p.name !== name) });
  return Response.json({ ok: true });
}
