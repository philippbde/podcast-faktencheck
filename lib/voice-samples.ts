import type { Segment, Session, Speaker } from "./types";

export function monogram(person: Speaker) {
  if (!person.name) return person.label.replace(/^Sprecher\s+/i, "").slice(0, 1).toUpperCase() || "?";
  const name = person.name.replace(/^(?:Gast|Host|Moderator(?:in)?)\s*\((.+)\)$/i, "$1");
  const parts = name.match(/[\p{L}\p{N}]+/gu);
  if (!parts) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts.at(-1)![0] : "")).toLocaleUpperCase("de");
}

/** Pro Stimme zuerst eine längere Gesprächsstelle. Einspieler stammen von fremden Stimmen. */
export function voiceSamples(segments: Segment[], except?: string) {
  const groups = new Map<string, Segment[]>();
  for (const seg of segments) {
    if (seg.id === except || seg.kind === "clip" || !seg.text.trim()) continue;
    const list = groups.get(seg.speakerId) ?? [];
    list.push(seg);
    groups.set(seg.speakerId, list);
  }
  const score = (seg: Segment) =>
    (!seg.kind || seg.kind === "conversation" ? 4 : 0) +
    (seg.end - seg.start >= 4 ? 2 : 0) + (seg.manualSpeakerId ? 1 : 0);
  for (const list of groups.values()) list.sort((a, b) => score(b) - score(a));
  return groups;
}

export function previewSource(session: Session) {
  if (session.source === "live") return null;
  return session.audioFile ? `/api/sessions/${session.id}/media` : session.audioUrl;
}

/** Eigener Ton, damit die Probe weder Position noch Analysefortschritt der Folge verändert. */
export function playSample(player: HTMLAudioElement, segment: Segment, offset: number, done: (failed: boolean) => void) {
  const audio = new Audio();
  const start = Math.max(0, segment.start + offset);
  const end = Math.min(start + 7, segment.end + offset);
  const wasPlaying = !player.paused;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  function finish(failed = false, resume = true) {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    player.removeEventListener("play", interrupt);
    player.removeEventListener("seeking", interrupt);
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    if (resume && wasPlaying && player.isConnected && player.paused) void player.play().catch(() => {});
    done(failed);
  }
  const interrupt = () => finish(false, false);
  if (end <= start) {
    finish(true);
    return finish;
  }
  if (wasPlaying) player.pause();
  player.addEventListener("play", interrupt);
  player.addEventListener("seeking", interrupt);
  audio.volume = player.volume;
  audio.muted = player.muted;
  audio.src = player.currentSrc || player.src;
  audio.currentTime = start;
  audio.onended = () => finish();
  audio.onerror = () => finish(true);
  audio.ontimeupdate = () => {
    if (audio.currentTime >= end) finish();
  };
  // Die Zeitgrenze gilt auch, wenn beim Laden oder Puffern keine Events mehr kommen.
  timer = setTimeout(() => finish(true), 15000);
  audio.onplaying = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => finish(), Math.max(0, end - audio.currentTime) * 1000);
  };
  void audio.play().catch(() => finish(true));
  return finish;
}
