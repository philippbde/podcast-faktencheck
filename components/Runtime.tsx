"use client";
import { AlertTriangle, Check, Link2, X, ExternalLink, Gauge, Loader2, Mic, Pause, Play, RotateCcw, RotateCw, Square } from "lucide-react";
import { openRecorder, stopRecorder, tabCommand, useRecorder, useTabRemote } from "@/lib/tabRemote";
import { useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { levelOf, stricter } from "@/lib/checklevels";
import { useCheckThreshold } from "./CheckLevel";
import { fmtTime } from "@/lib/tree";
import { PAUSED, pauseText } from "@/lib/subscription-limit";
import type { Snapshot } from "@/lib/types";

/** Episoden mit Ton: zweite Zeile der Werkzeugleiste mit dem Player, an denselben Kanten wie der Inhalt. */
export function SessionRuntime({ s }: { s: Snapshot }) {
  const { session } = s;
  const hasAudio = !!(session.audioFile || session.audioUrl);
  if (session.source === "live" || !hasAudio) return null;
  return (
    <div className="mx-auto flex max-w-[1600px] items-center gap-3 px-4 pb-2 sm:px-6">
      <Player key={session.id} s={s} />
    </div>
  );
}

/** Live: Mithören, Podcast-Tab und Beenden kompakt in der Werkzeugleiste. */
export function LiveTransport({ s }: { s: Snapshot }) {
  if (s.session.source !== "live") return null;
  return <LiveCapture s={s} />;
}

/**
 * Hinweise in der Hauptspalte über dem Inhalt: Abbruch (z. B. Abo-Limit),
 * fehlgeschlagene Prüfungen oder Kontext-Recherche, pausierte Gliederung, Kostenbremse.
 */
export function SessionNotices({ s }: { s: Snapshot }) {
  const { status, progress, source, throttle } = s.session;
  if (source === "demo") return null;
  const failedChecks = s.claims.some((c) => c.verdict === "unchecked" && c.reasoning.startsWith("Prüfung fehlgeschlagen:"));
  const paused = progress.startsWith("Gliederung pausiert");
  const problems = [paused ? progress : "", failedChecks ? "Faktenchecks fehlgeschlagen." : "", s.session.contextStatus === "error" ? "Kontext-Recherche fehlgeschlagen." : ""].filter(Boolean);
  const banner = "flex items-center gap-2.5 rounded-[10px] px-3.5 py-2 text-[13px] leading-snug";
  return (
    <>
      {status === "error" ? (
        <div role="alert" className={`${banner} bg-bad/8`}>
          <AlertTriangle size={15} className="shrink-0 text-bad" />
          <p className="min-w-0 flex-1">
            <span className="font-semibold">Verarbeitung abgebrochen.</span> <span className="text-ink-2">{progress || "Unbekannter Fehler."}</span>
          </p>
          <RetryButton id={s.session.id} />
        </div>
      ) : problems.length > 0 ? (
        <div role="status" className={`${banner} bg-warn/10`}>
          <AlertTriangle size={15} className="shrink-0 text-warn" />
          <p className="min-w-0 flex-1 text-ink-2">{problems.join(" ")}</p>
          <RetryButton id={s.session.id} />
        </div>
      ) : null}
      {(status === "running" || s.claims.some((c) => c.verdict === "pending")) && <PauseNotice id={s.session.id} className={`${banner} bg-warn/10`} />}
      {source === "live" && (s.session.contextStatus === "running" || s.session.contextStatus === "needs_link" || s.session.contextStatus === "done") && (
        <ContextNotice key={`${s.session.id}:${s.session.contextStatus}`} status={s.session.contextStatus} />
      )}
      {throttle === "on" && <ThrottleNotice id={s.session.id} className={`${banner} bg-warn/10`} />}
    </>
  );
}

/** Abo-Limit erreicht: Die App wartet und holt alles nach. */
function PauseNotice({ id, className }: { id: string; className: string }) {
  const [until, setUntil] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => fetch("/api/activity").then((r) => r.json()).then((a) => alive && setUntil(a.pausedUntil ?? null)).catch(() => {});
    void load();
    const timer = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  if (!until) return null;
  return (
    <div role="status" className={className}>
      <Pause size={15} className="shrink-0 text-warn" />
      <p className="min-w-0 flex-1 text-ink-2">{pauseText(until)} Das Transkript läuft weiter, der Rest wird nachgeholt.</p>
      <RetryButton id={id} />
    </div>
  );
}

function ContextNotice({ status }: { status: "running" | "needs_link" | "done" }) {
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (status !== "done" || dismissed) return;
    const timer = setTimeout(() => setDismissed(true), 5000);
    return () => clearTimeout(timer);
  }, [status, dismissed]);

  if (dismissed) return null;
  return (
    <div role="status" className="flex w-fit items-center gap-1.5 rounded-full bg-accent/8 pl-2.5 pr-1 text-xs text-ink-2">
      {status === "running" ? (
        <><Loader2 size={13} className="animate-spin" /><span>Kontext wird recherchiert …</span></>
      ) : (
        <>
          {status === "done" ? <Check size={14} className="text-good" /> : <Link2 size={14} />}
          <button className="py-1 hover:underline" onClick={() => useStore.getState().setOverlay("context")}>
            {status === "done" ? "Kontext gefunden" : "Link zur Folge ergänzen"}
          </button>
        </>
      )}
      <button aria-label="Kontexthinweis schließen" className="grid size-6 place-items-center rounded-full hover:bg-accent/10" onClick={() => setDismissed(true)}>
        <X size={13} />
      </button>
    </div>
  );
}

/** Geschätzte Claude-Kosten der Folge, z. B. „≈ 0,42 $“. */
/** Statuszeile unter dem Titel: was gerade läuft. */
export function SessionStatus({ s }: { s: Snapshot }) {
  if (s.session.source === "demo") return null;
  return <Status s={s} />;
}

/** Kostenbremse: ab 2 $ Claude-Kosten prüft die Folge sparsamer – mit Knopf zum Zurücknehmen. */
function ThrottleNotice({ id, className }: { id: string; className: string }) {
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
    <div role="status" className={className}>
      <Gauge size={15} className="shrink-0 text-warn" />
      <p className="min-w-0 flex-1">
        <span className="font-semibold">Kostenbremse:</span>{" "}
        <span className="text-ink-2">
          {threshold === null ? "Über 2 $ Claude-Kosten, Prüfung gedrosselt, nur Sonnet." : `Über 2 $ Claude-Kosten, geprüft wird „${levelOf(stricter(threshold)).label}“, nur Sonnet.`} Kontrollen und Einordnungen laufen seltener; per Klick prüfen geht weiterhin.
        </span>
      </p>
      <button onClick={undo} disabled={busy} className="btn btn-sm shrink-0">
        Rückgängig
      </button>
    </div>
  );
}

function Status({ s }: { s: Snapshot }) {
  const { status, progress } = s.session;
  // Fehler und Pausen stehen in der Hinweisleiste über dem Inhalt (SessionNotices)
  if (status === "error") return null;
  const pending = s.claims.filter((c) => c.verdict === "pending").length;
  const parts = [progress.startsWith("Gliederung pausiert") ? "Gliederung pausiert" : progress.startsWith(PAUSED) ? PAUSED : progress, pending ? `${pending} ${pending === 1 ? "Aussage wird" : "Aussagen werden"} geprüft` : ""].filter(Boolean);
  if (!parts.length) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-ink-3">
      {(status === "running" || pending > 0) && <Loader2 size={11} className="shrink-0 animate-spin text-accent" />}
      <span className="truncate">{parts.join(" · ")}</span>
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
    <button type="button" disabled={busy} onClick={() => void retry()} className="btn btn-sm shrink-0" title="Pausierte oder fehlgeschlagene Verarbeitung und Prüfungen jetzt erneut versuchen">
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
      {follow && <span className="hidden shrink-0 text-[11px] font-medium text-accent sm:inline" title="Die Gliederung folgt der Wiedergabe">Beim Abspielen</span>}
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
        className={`btn btn-sm tabular-nums ${offset || syncPick ? "text-accent" : "text-ink-2"}`}
        title="Transkript und Player abgleichen (z. B. wenn vorne Werbung eingespielt wird)"
        aria-expanded={open}
      >
        {syncPick ? "Absatz anklicken …" : offset ? `Versatz ${fmtOffset(offset)}` : "Abgleichen"}
      </button>
      {open && (
        <div className="popover absolute top-full left-0 z-40 mt-2 w-72 space-y-2.5 p-3 text-xs text-ink-2 sm:right-0 sm:left-auto">
          <p>Läuft das Transkript dem Ton voraus oder hinterher? Spiele die Folge ab, bis gesprochen wird, und klicke dann im Transkript auf den Absatz, der gerade zu hören ist.</p>
          <button
            type="button"
            onClick={() => {
              useStore.getState().setSyncPick(!syncPick);
              useStore.getState().toggleTranscript(true);
              setOpen(false);
            }}
            className="btn btn-primary w-full"
          >
            {syncPick ? "Abbrechen" : "Absatz im Transkript wählen"}
          </button>
          <div className="flex items-center justify-between gap-1">
            <span className="text-ink-3">Feinabstimmung</span>
            <span className="flex gap-1">
              {[-10, -1, 1, 10].map((d) => (
                <button key={d} type="button" onClick={() => nudge(d)} className="btn btn-sm tabular-nums" title={d > 0 ? "Transkript später ansetzen" : "Transkript früher ansetzen"}>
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
  const id = s.session.id;
  const noTabAudio = useNoTabAudio();
  const recorder = useRecorder(id);
  const { media } = useTabRemote();
  const contextSent = useRef("");
  const contextPending = useRef(false);
  useEffect(() => {
    const capture = `${id}:${recorder?.since}`;
    if (!recorder?.recording || !media?.playing || !media.title || contextPending.current || contextSent.current === capture) return;
    contextPending.current = true;
    void fetch(`/api/sessions/${id}/tab-context`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: media.title, site: media.site }),
      signal: AbortSignal.timeout(8000),
    }).then(res => { if (res.ok) contextSent.current = capture; }).catch(() => {}).finally(() => { contextPending.current = false; });
  }, [id, recorder?.recording, recorder?.since, recorder?.at, media?.playing, media?.title, media?.site]);

  const done = s.session.status === "done";
  const end = async () => {
    await fetch(`/api/sessions/${id}/live`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "end" }) });
  };
  // Kompakt in der Werkzeugleiste: Hauptknopf mit fester Mindestbreite, Hinweis-Symbol nur bei Bedarf, Tab-Steuerung nur mit Erweiterung, Beenden.
  const recording = !!recorder?.recording;
  const main = "btn h-7 min-w-[7.5rem] shrink-0 px-2.5 text-xs tabular-nums";
  const note = recorder?.error ? { icon: <AlertTriangle size={14} className="text-bad" />, text: recorder.error }
    : recorder?.offline ? { icon: <AlertTriangle size={14} className="text-warn" />, text: `Verbindung zur App unterbrochen – das Fenster puffert (${recorder.buffered} Pakete)` }
    : recording && recorder.buffered > 3 ? { icon: <Loader2 size={14} className="animate-spin text-ink-3" />, text: `Puffer wird nachgeschickt (${recorder.buffered} Pakete)` }
    : recorder && !recorder.recording ? { icon: <ExternalLink size={13} className="text-accent" />, text: "Aufnahmefenster offen – dort den Tab wählen. Klick holt es nach vorn." }
    : null;
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {recording ? (
        <button onClick={() => stopRecorder(id)} className={`${main} btn-danger`} title="Mithören beenden und auswerten">
          <span className="size-2 animate-pulse rounded-full bg-white" />
          <span className="hidden 2xl:inline">Mithören</span> {fmtTime((Date.now() - recorder.since) / 1000)} <Square size={11} fill="currentColor" />
        </button>
      ) : noTabAudio ? (
        <span role="note" className={`${main} cursor-default bg-warn/12 text-ink shadow-none`} title="Safari kann beim Teilen keinen Ton mitschicken – bitte diese Seite in Chrome oder Edge öffnen.">
          <AlertTriangle size={13} className="shrink-0 text-warn" /> <span className="truncate">Safari: kein Ton</span>
        </span>
      ) : (
        <button
          onClick={() => {
            // Eigenes Fenster: Chromes Freigabe-Hinweis sitzt dort, und die Aufnahme übersteht ein Neuladen der App.
            if (!openRecorder(id)) notify("Bitte Pop-ups für die App erlauben und erneut auf Mithören klicken.");
          }}
          className={`${main} btn-primary`}
          title={`${s.segments.length ? "Weiter mithören. " : ""}Öffnet ein kleines Aufnahmefenster. Dort den Tab mit dem Podcast wählen und „Tab-Audio teilen“ eingeschaltet lassen.`}
        >
          <Mic size={13} /> <span className="2xl:hidden">Mithören</span><span className="hidden 2xl:inline">{s.segments.length ? "Weiter mithören" : "Mithören"}</span>
        </button>
      )}
      {note && (
        <button
          type="button"
          disabled={!recorder || !!recorder.recording}
          onClick={() => openRecorder(id)}
          className="tool shrink-0 disabled:cursor-default disabled:opacity-100"
          title={note.text}
          aria-label={note.text}
        >
          {note.icon}
        </button>
      )}
      <TabControls />
      {!done && (
        <button onClick={end} disabled={recording} className="btn h-7 shrink-0 px-2.5 text-xs" title={recording ? "Erst das Mithören beenden" : "Folge abschließen. Sie bleibt im Verlauf erhalten."}>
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
  const btn = "tool";
  // Ohne Chrome-Erweiterung lässt sich der Podcast-Tab nicht steuern: dann gar nicht erst zeigen
  if (!ready) return null;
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
      <span className="ml-0.5 hidden max-w-32 truncate text-[11px] text-ink-3 tabular-nums 2xl:inline">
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
