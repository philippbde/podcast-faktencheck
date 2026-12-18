import { createSession, listSessions } from "@/lib/db";
import { startEpisode, startResearch } from "@/lib/pipeline";
import { claudeReady, getSettings } from "@/lib/settings";
import { newId } from "@/lib/tree";
import type { Session } from "@/lib/types";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(listSessions());
}

/** Legt eine Episode- oder Live-Session an und startet die Verarbeitung. */
export async function POST(req: Request) {
  const b = (await req.json()) as { profile?: string; source: "episode" | "live"; title?: string; audioUrl?: string; sourceUrl?: string; mode?: "complete" | "follow"; notes?: string; feedDate?: string; feedDescription?: string };
  const settings = getSettings();
  const aiProfile = b.profile ? settings.profiles?.find(p => p.name === b.profile) : undefined;
  if (b.profile && !aiProfile) return Response.json({ error: "Profil nicht mehr vorhanden." }, { status: 400 });
  const st = { ...settings, ...aiProfile };
  const missing = [!st.deepgramKey && "Deepgram", (!claudeReady(st) || !claudeReady(st, "aux")) && "Claude"].filter(Boolean);
  if (missing.length) return Response.json({ error: `Es fehlt noch der API-Key für ${missing.join(" und ")}.`, needsSettings: true }, { status: 400 });
  if (b.source === "episode" && !b.audioUrl) return Response.json({ error: "Keine Audio-Adresse" }, { status: 400 });

  const now = new Date();
  const s: Session = {
    aiProfile,
    id: newId("s"),
    title: b.title?.trim() || (b.source === "live" ? `Tab-Mithören ${now.toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })}` : "Folge"),
    source: b.source,
    sourceUrl: b.sourceUrl ?? null,
    audioUrl: b.source === "episode" ? b.audioUrl! : null,
    summary: "",
    status: "idle",
    createdAt: now.toISOString(),
    mode: b.source === "live" ? "live" : b.mode === "follow" ? "follow" : "complete",
    progress: b.source === "live" ? "Bereit – teile einen Tab, um zu starten." : "",
    costUsd: 0,
    analyzedUntil: 0,
    contextNotes: b.notes?.trim().slice(0, 12000) ?? "",
    contextDossier: "",
    contextStatus: "",
    throttle: "",
  };
  const feedDescription = s.source === "episode" && typeof b.feedDescription === "string" ? b.feedDescription.trim().slice(0, 1800) : "";
  const feedDate = s.source === "episode" && typeof b.feedDate === "string" ? b.feedDate.trim().slice(0, 80) : "";
  if (s.source === "episode" && s.sourceUrl) {
    s.contextNotes = [s.title, s.sourceUrl, feedDate && `Veröffentlicht laut Feed: ${feedDate}`, feedDescription && `Folgenbeschreibung: ${feedDescription}`, b.notes?.trim()].filter(Boolean).join("\n\n").slice(0, 12000);
  }
  createSession(s);
  // Rechercheauftrag zuerst anstoßen – die Gliederung wartet darauf
  if (b.notes?.trim() || (s.sourceUrl && s.sourceUrl !== s.audioUrl && !feedDescription)) startResearch(s.id, s.contextNotes);
  if (b.source === "episode") void startEpisode(s.id);
  return Response.json({ id: s.id });
}
