"use client";
import { Overlays } from "./Overlays";
import { AlertTriangle, Gauge, Loader2, Mic, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { fmtTime } from "@/lib/tree";
import type { Snapshot } from "@/lib/types";

/** Zeile unter dem Kopf: Player (Episode) bzw. Aufnahme (Live), Fortschritt und Kosten. */
export function SessionRuntime({ s }: { s: Snapshot }) {
  const { session } = s;
  if (session.source === "demo") return null;
  return (
    <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-2 px-4 pb-2.5 sm:px-6">
      {session.source === "episode" && session.audioUrl && <Player s={s} />}
      {session.source === "live" && <LiveCapture s={s} />}
      <Status s={s} />
      {session.throttle === "on" && <ThrottleNotice id={session.id} />}
      <div className="relative ml-auto">
      <button onClick={() => useStore.getState().setOverlay("usage")} className=" text-[11px] text-ink-3 tabular-nums hover:text-ink hover:underline" title="Geschätzte API-Kosten dieser Folge – Klick für die Aufschlüsselung">
        ≈ {session.costUsd.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $
      </button>
      <Overlays id="usage" />
      </div>
    </div>
  );
}

/** Kostenbremse: ab 2 $ Claude-Kosten prüft die Folge sparsamer – mit Knopf zum Zurücknehmen. */
function ThrottleNotice({ id }: { id: string }) {
  const notify = useStore((x) => x.notify);
  const [busy, setBusy] = useState(false);
  async function undo() {
    setBusy(true);
    const res = await fetch(`/api/sessions/${id}/throttle`, { method: "POST" });
    const p = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return notify(p.error ?? "Konnte die Kostenbremse nicht aufheben.");
    notify(p.queued > 0 ? `Kostenbremse aufgehoben. ${p.queued} ausgelassene ${p.queued === 1 ? "Fakt wird" : "Fakten werden"} jetzt nachgeprüft.` : "Kostenbremse aufgehoben. Es wird wieder wie eingestellt geprüft.");
  }
  return (
    <span className="flex items-center gap-1.5 rounded-full bg-warn/15 px-3 py-1 text-xs text-ink" title="Diese Folge hat über 2 $ Claude-Kosten. Es wird eine Stufe sparsamer und nur mit Sonnet geprüft. Per Klick prüfen geht weiterhin.">
      <Gauge size={13} className="shrink-0 text-warn" />
      Über 2 $: Prüfung gedrosselt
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
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-bad">
        <AlertTriangle size={13} className="shrink-0" /> <span className="truncate">{progress || "Fehler"}</span>
      </span>
    );
  const parts = [progress, pending ? `${pending} ${pending === 1 ? "Fakt wird" : "Fakten werden"} geprüft` : ""].filter(Boolean);
  if (!parts.length) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-2">
      {(status === "running" || pending > 0) && <Loader2 size={13} className="shrink-0 animate-spin text-accent" />}
      <span className="truncate">{parts.join(" · ")}</span>
    </span>
  );
}

function Player({ s }: { s: Snapshot }) {
  const ref = useRef<HTMLAudioElement>(null);
  const seek = useStore((x) => x.seek);
  const follow = s.session.mode === "follow";
  const lastSent = useRef(-1);

  // Zeitsprünge aus Fakten/Transkript an den Player geben
  useEffect(() => {
    const a = ref.current;
    if (!a || !seek) return;
    a.currentTime = seek.t;
    void a.play().catch(() => {});
  }, [seek?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  function report() {
    const a = ref.current;
    if (!follow || !a) return;
    if (Math.abs(a.currentTime - lastSent.current) < 5) return;
    lastSent.current = a.currentTime;
    void fetch(`/api/sessions/${s.session.id}/position`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: a.currentTime }) });
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 sm:max-w-xl">
      <audio ref={ref} src={s.session.audioUrl!} controls preload="metadata" className="h-8 min-w-0 flex-1" onTimeUpdate={report} onSeeked={report} />
      {follow && <span className="hidden shrink-0 rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-semibold text-accent sm:inline">Mitlaufen</span>}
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

  if (rec)
    return (
      <button onClick={() => rec.stop()} className="flex items-center gap-2 rounded-full bg-bad px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm" title="Aufnahme stoppen und auswerten">
        <span className="size-2 animate-pulse rounded-full bg-white" />
        Aufnahme {fmtTime((Date.now() - since) / 1000)} <Square size={11} fill="currentColor" />
      </button>
    );

  const done = s.session.status === "done";
  const end = async () => {
    await fetch(`/api/sessions/${id}/live`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "end" }) });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {noTabAudio ? (
        <span className="flex items-center gap-1.5 rounded-full bg-warn/15 px-3 py-1.5 text-xs text-ink">
          <AlertTriangle size={13} className="shrink-0 text-warn" />
          Safari kann beim Teilen keinen Ton mitschicken – bitte diese Seite in Chrome oder Edge öffnen.
        </span>
      ) : (
        <button onClick={start} className="flex items-center gap-2 rounded-full bg-accent px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-90" title="Wähle im Dialog den Tab mit dem Podcast und aktiviere „Tab-Audio teilen“.">
          <Mic size={13} /> {s.segments.length ? "Weiter mithören" : "Tab teilen & mithören"}
        </button>
      )}
      {!done && (
        <button onClick={end} className="rounded-full border border-line px-3 py-1.5 text-xs font-medium text-ink-2 hover:border-ink-3 hover:text-ink" title="Session abschließen – bleibt im Verlauf erhalten">
          Beenden
        </button>
      )}
    </div>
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

/** Fakt prüfen lassen (Button „Prüfen“ / „Erneut prüfen“). */
export async function requestCheck(sessionId: string, claimId: string, notify: (t: string) => void) {
  const res = await fetch(`/api/sessions/${sessionId}/claims/${claimId}/check`, { method: "POST" });
  if (!res.ok) notify((await res.json().catch(() => ({}))).error ?? "Prüfung konnte nicht gestartet werden.");
}
