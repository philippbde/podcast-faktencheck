"use client";
import { Overlays } from "./Overlays";
import { AlertTriangle, ExternalLink, Gauge, Loader2, Mic, Pause, Play, RotateCcw, RotateCw, Square } from "lucide-react";
import { openRecorder, stopRecorder, tabCommand, useRecorder, useTabRemote } from "@/lib/tabRemote";
import { useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { levelOf, stricter } from "@/lib/checklevels";
import { useCheckThreshold } from "./CheckLevel";
import { fmtTime } from "@/lib/tree";
import type { Snapshot } from "@/lib/types";

/** Zeile unter dem Kopf: Player (Episode) bzw. Aufnahme (Live), Fortschritt und Kosten. */
export function SessionRuntime({ s }: { s: Snapshot }) {
  const { session } = s;
  const isDemo = session.source === "demo";
  const hasAudio = !!(session.audioFile || session.audioUrl);
  // Live: Mithören und Kostenbremse stehen platzsparend in der Filterzeile (LiveControls).
  if (session.source === "live" || (isDemo && !hasAudio)) return null;
  return (
    <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-2 px-4 pb-2.5 sm:px-6">
      {hasAudio && <Player key={session.id} s={s} />}
      {!isDemo && session.throttle === "on" && <ThrottleNotice id={session.id} />}
      {isDemo && <span className="ml-auto text-[11px] text-ink-3">Demo · vorbereitete Analyse, keine Zugänge nötig</span>}
    </div>
  );
}

/** Mithören-Steuerung einer Live-Folge, in der Filterzeile. */
export function LiveControls({ s }: { s: Snapshot }) {
  if (s.session.source !== "live") return null;
  return <div className="flex shrink-0 items-center gap-2">
    <LiveCapture s={s} />
    {s.session.throttle === "on" && <ThrottleNotice id={s.session.id} />}
  </div>;
}

/** Kopfzeile: was gerade läuft, und die Kosten der Folge. */
export function SessionStatus({ s }: { s: Snapshot }) {
  if (s.session.source === "demo") return null;
  return <>
    <span className="relative shrink-0">
      <button onClick={() => useStore.getState().setOverlay("usage")} className="text-[11px] text-ink-3 tabular-nums hover:text-ink hover:underline" title="Geschätzte API-Kosten dieser Folge – Klick für die Aufschlüsselung">
        · ≈ {s.session.costUsd.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $
      </button>
      <Overlays id="usage" />
    </span>
    <Status s={s} />
  </>;
}

/** Kostenbremse: ab 2 $ Claude-Kosten prüft die Folge sparsamer – mit Knopf zum Zurücknehmen. */
function ThrottleNotice({ id }: { id: string }) {
  const threshold = useCheckThreshold();
  const notify = useStore((x) => x.notify);
  const [busy, setBusy] = useState(false);
  async function undo() {
    setBusy(true);
    const res = await fetch(`/api/sessions/${id}/throttle`, { method: "POST" });
    const p = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return notify(p.error ?? "Konnte die Kostenbremse nicht aufheben.");
    notify(p.queued > 0 ? `Kostenbremse aufgehoben. ${p.queued} ausgelassene ${p.queued === 1 ? "Aussage wird" : "Aussagen werden"} jetzt nachgeprüft.` : "Kostenbremse aufgehoben. Es wird wieder wie eingestellt geprüft.");
  }
  return (
    <span className="flex items-center gap-1.5 rounded-full bg-warn/15 px-3 py-1 text-xs text-ink" title="Diese Folge hat über 2 $ Claude-Kosten. Sonnet prüft die Aussagen. Kontrollen und Einordnungen laufen seltener. Per Klick prüfen geht weiterhin.">
      <Gauge size={13} className="shrink-0 text-warn" />
      {threshold === null ? "Über 2 $: Prüfung gedrosselt, nur Sonnet" : `Über 2 $: „${levelOf(stricter(threshold)).label}“, nur Sonnet`}
      <button onClick={undo} disabled={busy} className="ml-1 font-semibold text-accent hover:underline disabled:opacity-50">
        Rückgängig
      </button>
    </span>
  );
}

function Status({ s }: { s: Snapshot }) {
  const { status, progress } = s.session;
  const pending = s.claims.filter((c) => c.verdict === "pending").length;
  if (status === "error")
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-bad">
        <AlertTriangle size={13} className="shrink-0" /> <span className="truncate">{progress || "Fehler"}</span>
        <RetryButton id={s.session.id} />
      </span>
    );
  const failedChecks = s.claims.some((c) => c.verdict === "unchecked" && c.reasoning.startsWith("Prüfung fehlgeschlagen:"));
  const retry = failedChecks || s.session.contextStatus === "error" || progress.startsWith("Gliederung pausiert");
  const parts = [progress, pending ? `${pending} ${pending === 1 ? "Aussage wird" : "Aussagen werden"} geprüft` : "", failedChecks ? "Faktenprüfung fehlgeschlagen" : "", s.session.contextStatus === "error" ? "Kontext-Recherche fehlgeschlagen" : ""].filter(Boolean);
  if (!parts.length) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-2">
      {(status === "running" || pending > 0) && <Loader2 size={13} className="shrink-0 animate-spin text-accent" />}
      <span className="truncate">{parts.join(" · ")}</span>
      {retry && <RetryButton id={s.session.id} />}
    </span>
  );
}

function RetryButton({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const notify = useStore((x) => x.notify);
  async function retry() {
    setBusy(true);
    try {
      const res = await fetch(`/api/sessions/${id}/retry`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ t: useStore.getState().playbackTime }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Fortsetzen fehlgeschlagen.");
      notify("Verarbeitung wird fortgesetzt. Fehlgeschlagene Prüfungen werden erneut versucht.");
    } catch (e) {
      notify(e instanceof Error ? e.message : "Fortsetzen fehlgeschlagen.");
    } finally { setBusy(false); }
  }
  return (
    <button type="button" disabled={busy} onClick={() => void retry()} className="ml-2 inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line px-3 py-1 text-xs font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50" title="Nach dem Aufladen fehlgeschlagene Verarbeitung und Prüfungen erneut versuchen">
      <RotateCw size={12} className={busy ? "animate-spin" : ""} /> {busy ? "Setze fort …" : "Erneut versuchen"}
    </button>
  );
}

function Player({ s }: { s: Snapshot }) {
  const ref = useRef<HTMLAudioElement>(null);
  const seek = useStore((x) => x.seek);
  const follow = s.session.mode === "follow";
  const offset = s.session.audioOffset ?? 0;
  const lastSent = useRef(-1);

  // Zeitsprünge aus Aussagen/Transkript an den Player geben (Transkriptzeit → Playerzeit)
  useEffect(() => {
    const a = ref.current;
    if (!a || !seek) return;
    a.currentTime = Math.max(0, seek.t + offset);
    void a.play().catch(() => {});
  }, [seek?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  function report(force = false) {
    const a = ref.current;
    if (!a) return;
    // Player und Transkript können versetzt sein (z. B. vorgeschaltete Werbung): alles rechnet in Transkriptzeit
    const t = Math.max(0, a.currentTime - offset);
    useStore.getState().setPlaybackTime(t);
    if (!follow || s.session.source === "demo") return;
    if (!force && Math.abs(t - lastSent.current) < 5) return;
    lastSent.current = t;
    void fetch(`/api/sessions/${s.session.id}/position`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t }) });
  }

  // Versatz geändert: Position sofort neu melden
  useEffect(() => report(true), [offset]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 sm:max-w-xl">
      <audio ref={ref} src={s.session.audioFile ? `/api/sessions/${s.session.id}/media` : s.session.audioUrl!} controls preload="metadata" className="h-8 min-w-0 flex-1" onTimeUpdate={() => report()} onSeeking={() => report(true)} onEnded={() => report(true)} onLoadedMetadata={() => report(true)} />
      {s.session.source !== "demo" && (!s.session.audioFile || offset !== 0) && <SyncControl s={s} />}
      {follow && <span className="hidden shrink-0 rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-semibold text-accent sm:inline">Mitlaufen</span>}
    </div>
  );
}

/** Versatz zwischen Player und Transkript, z. B. wenn beim Abspielen Werbung vorgeschaltet wird, die bei der Transkription fehlte. */
export async function saveAudioOffset(id: string, offset: number) {
  const res = await fetch(`/api/sessions/${id}/offset`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ offset }) });
  if (!res.ok) useStore.getState().notify((await res.json().catch(() => ({}))).error ?? "Abgleich fehlgeschlagen.");
}

function fmtOffset(o: number) {
  const r = Math.round(o);
  return `${r < 0 ? "−" : "+"}${fmtTime(Math.abs(r))}`;
}

function SyncControl({ s }: { s: Snapshot }) {
  const [open, setOpen] = useState(false);
  const syncPick = useStore((x) => x.syncPick);
  const offset = s.session.audioOffset ?? 0;
  const id = s.session.id;
  const nudge = (d: number) => void saveAudioOffset(id, offset + d);
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${offset || syncPick ? "border-accent text-accent" : "border-line text-ink-3 hover:border-accent hover:text-accent"}`}
        title="Transkript und Player abgleichen (z. B. wenn vorne Werbung eingespielt wird)"
        aria-expanded={open}
      >
        {syncPick ? "Absatz anklicken …" : offset ? `Versatz ${fmtOffset(offset)}` : "Abgleichen"}
      </button>
      {open && (
        <div className="absolute top-full left-0 z-40 mt-2 w-72 space-y-2.5 rounded-xl border border-line bg-surface p-3 text-xs text-ink-2 shadow-lg sm:right-0 sm:left-auto">
          <p>Läuft das Transkript dem Ton voraus oder hinterher? Spiele die Folge ab, bis gesprochen wird, und klicke dann im Transkript auf den Absatz, der gerade zu hören ist.</p>
          <button
            type="button"
            onClick={() => {
              useStore.getState().setSyncPick(!syncPick);
              useStore.getState().toggleTranscript(true);
              setOpen(false);
            }}
            className="w-full rounded-full bg-ink px-3 py-1.5 font-medium text-bg"
          >
            {syncPick ? "Abbrechen" : "Absatz im Transkript wählen"}
          </button>
          <div className="flex items-center justify-between gap-1">
            <span className="text-ink-3">Feinabstimmung</span>
            <span className="flex gap-1">
              {[-10, -1, 1, 10].map((d) => (
                <button key={d} type="button" onClick={() => nudge(d)} className="rounded-full border border-line px-2 py-0.5 tabular-nums hover:border-accent hover:text-accent" title={d > 0 ? "Transkript später ansetzen" : "Transkript früher ansetzen"}>
                  {d > 0 ? `+${d}` : `−${-d}`} s
                </button>
              ))}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>Versatz: <b className="text-ink tabular-nums">{fmtOffset(offset)}</b></span>
            {offset !== 0 && (
              <button type="button" onClick={() => void saveAudioOffset(id, 0)} className="text-ink-3 hover:text-ink hover:underline">
                Zurücksetzen
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function LiveCapture({ s }: { s: Snapshot }) {
  const notify = useStore((x) => x.notify);
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [since, setSince] = useState(0);
  const [, tick] = useState(0);
  const chain = useRef(Promise.resolve());
  const id = s.session.id;
  const noTabAudio = useNoTabAudio();
  const recorder = useRecorder(id);

  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [rec]);

  async function start() {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        // Chrome: Tab-Audio bzw. Systemaudio anbieten
        systemAudio: "include",
        selfBrowserSurface: "exclude",
      } as DisplayMediaStreamOptions);
    } catch {
      return; // abgebrochen
    }
    const audio = stream.getAudioTracks();
    stream.getVideoTracks().forEach((t) => t.stop());
    if (!audio.length) {
      notify("Es wurde kein Ton geteilt. Bitte beim Teilen einen Tab wählen und „Tab-Audio teilen“ einschalten.");
      return;
    }
    const res = await fetch(`/api/sessions/${id}/live`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "start" }) });
    if (!res.ok) {
      audio.forEach((t) => t.stop());
      notify(`Start fehlgeschlagen: ${(await res.json().catch(() => ({}))).error ?? res.status}`);
      return;
    }
    const mr = new MediaRecorder(new MediaStream(audio), { mimeType: "audio/webm;codecs=opus", audioBitsPerSecond: 64000 });
    mr.ondataavailable = (e) => {
      if (!e.data.size) return;
      const blob = e.data;
      chain.current = chain.current.then(() =>
        fetch(`/api/sessions/${id}/audio`, { method: "POST", body: blob }).then(
          () => {},
          () => {},
        ),
      );
    };
    mr.onstop = () => {
      audio.forEach((t) => t.stop());
      chain.current = chain.current.then(() =>
        fetch(`/api/sessions/${id}/live`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "stop" }) }).then(() => {}),
      );
      setRec(null);
    };
    audio[0].onended = () => mr.state !== "inactive" && mr.stop();
    mr.start(1000);
    setSince(Date.now());
    setRec(mr);
  }

  // Seite verlassen = Aufnahme beenden
  useEffect(() => () => rec?.state === "recording" ? rec.stop() : undefined, [rec]);

  const done = s.session.status === "done";
  const end = async () => {
    await fetch(`/api/sessions/${id}/live`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "end" }) });
  };
  // Alles hat einen festen Platz: Hauptknopf gleicher Breite, ein Hinweis-Symbol, Tab-Steuerung, Beenden.
  const windowRec = !!recorder?.recording;
  const recording = windowRec || !!rec;
  const recSince = windowRec ? recorder!.since : since;
  const main = "flex h-7 w-28 shrink-0 xl:w-40 items-center justify-center gap-2 rounded-full px-3 text-xs font-semibold tabular-nums shadow-sm";
  const note = recorder?.error ? { icon: <AlertTriangle size={14} className="text-bad" />, text: recorder.error }
    : recorder?.offline ? { icon: <AlertTriangle size={14} className="text-warn" />, text: `Verbindung zur App unterbrochen – das Fenster puffert (${recorder.buffered} s)` }
    : windowRec && recorder!.buffered > 3 ? { icon: <Loader2 size={14} className="animate-spin text-ink-3" />, text: `Puffer wird nachgeschickt (${recorder!.buffered} s)` }
    : recorder && !recorder.recording ? { icon: <ExternalLink size={13} className="text-accent" />, text: "Aufnahmefenster offen – dort den Tab wählen. Klick holt es nach vorn." }
    : null;
  return (
    <div className="flex shrink-0 items-center gap-2">
      {recording ? (
        <button onClick={() => windowRec ? stopRecorder(id) : rec?.stop()} className={`${main} bg-bad text-white`} title="Aufnahme stoppen und auswerten">
          <span className="size-2 animate-pulse rounded-full bg-white" />
          <span className="hidden xl:inline">Aufnahme</span> {fmtTime((Date.now() - recSince) / 1000)} <Square size={11} fill="currentColor" />
        </button>
      ) : noTabAudio ? (
        <span className={`${main} bg-warn/15 font-medium text-ink shadow-none`} title="Safari kann beim Teilen keinen Ton mitschicken – bitte diese Seite in Chrome oder Edge öffnen.">
          <AlertTriangle size={13} className="shrink-0 text-warn" /> <span className="truncate">Safari: kein Ton</span>
        </span>
      ) : (
        <button
          onClick={() => {
            // Eigenes Fenster: Chromes Freigabe-Hinweis sitzt dort, und die Aufnahme übersteht ein Neuladen der App.
            if (!openRecorder(id)) void start();
          }}
          className={`${main} bg-accent text-white hover:opacity-90`}
          title={`${s.segments.length ? "Weiter mithören. " : ""}Öffnet ein kleines Aufnahmefenster. Dort den Tab mit dem Podcast wählen und „Tab-Audio teilen“ eingeschaltet lassen.`}
        >
          <Mic size={13} /> <span className="xl:hidden">Mithören</span><span className="hidden xl:inline">{s.segments.length ? "Weiter mithören" : "Mithören"}</span>
        </button>
      )}
      <button
        type="button"
        disabled={!note || !recorder || !!recorder.recording}
        onClick={() => openRecorder(id)}
        className="grid size-7 shrink-0 place-items-center rounded-full disabled:cursor-default"
        title={note?.text}
        aria-label={note?.text ?? "Kein Hinweis"}
      >
        {note?.icon}
      </button>
      <TabControls />
      {!done && (
        <button onClick={end} disabled={recording} className="h-7 shrink-0 rounded-full border border-line px-3 text-xs font-medium text-ink-2 hover:border-ink-3 hover:text-ink disabled:opacity-40" title={recording ? "Erst die Aufnahme stoppen" : "Session abschließen – bleibt im Verlauf erhalten"}>
          Beenden
        </button>
      )}
    </div>
  );
}

/** Pause/Spulen im Podcast-Tab – nur mit der Chrome-Erweiterung aus extension/. */
function TabControls() {
  const { ready, media } = useTabRemote();
  const notify = useStore((x) => x.notify);
  const run = async (cmd: "play" | "pause" | "seek", delta?: number) => {
    const r = await tabCommand(cmd, delta);
    if (!r) notify("Die Podcast-Steuerung antwortet nicht.");
    else if (!r.ok) notify(r.error ?? "Befehl fehlgeschlagen.");
  };
  const btn = "grid size-7 place-items-center rounded-full border border-line text-ink-2 hover:border-ink-3 hover:text-ink disabled:opacity-35 disabled:hover:border-line";
  return (
    <fieldset disabled={!ready} className="flex items-center gap-1" title={ready ? [media?.title ?? "Podcast-Tab", media?.site, media?.currentTime != null ? fmtTime(media.currentTime) : ""].filter(Boolean).join(" · ") : "Podcast-Tab steuern geht nur mit der Chrome-Erweiterung aus extension/"}>
      <button className={btn} onClick={() => void run("seek", -15)} aria-label="15 Sekunden zurück" title="15 Sekunden zurück">
        <RotateCcw size={13} />
      </button>
      <button className={btn} onClick={() => void run(media?.playing ? "pause" : "play")} aria-label={media?.playing ? "Podcast anhalten" : "Podcast fortsetzen"} title={media?.playing ? "Podcast anhalten" : "Podcast fortsetzen"}>
        {media?.playing ? <Pause size={13} /> : <Play size={13} />}
      </button>
      <button className={btn} onClick={() => void run("seek", 15)} aria-label="15 Sekunden vor" title="15 Sekunden vor">
        <RotateCw size={13} />
      </button>
      <span className="ml-1 hidden w-32 truncate text-[11px] text-ink-3 tabular-nums 2xl:inline">
        {media ? `${media.site}${media.currentTime != null ? ` · ${fmtTime(media.currentTime)}` : ""}` : ready ? "Kein Podcast-Tab" : "Ohne Erweiterung"}
      </span>
    </fieldset>
  );
}

/** Safari (macOS/iOS) liefert bei getDisplayMedia keinen Ton. */
function useNoTabAudio() {
  const [v, setV] = useState(false);
  useEffect(() => {
    const ua = navigator.userAgent;
    setV((/Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua)) || !navigator.mediaDevices?.getDisplayMedia);
  }, []);
  return v;
}

/** Aussage prüfen lassen (Button „Prüfen“ / „Erneut prüfen“). */
export async function requestCheck(sessionId: string, claimId: string, notify: (t: string) => void, options: { note?: string; openOnly?: boolean; through?: number } = {}) {
  const res = await fetch(`/api/sessions/${sessionId}/claims/${claimId}/check`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options),
  });
  if (!res.ok) notify((await res.json().catch(() => ({}))).error ?? "Prüfung konnte nicht gestartet werden.");
}
