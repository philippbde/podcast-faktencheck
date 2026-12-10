"use client";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { sseStats } from "@/lib/session-events";
import { useRecorder } from "@/lib/tabRemote";
import { fmtTime } from "@/lib/tree";
import type { DebugInfo } from "@/lib/pipeline";
import type { Snapshot } from "@/lib/types";

/**
 * „Statistiken für Nerds“ (wie bei YouTube): halbtransparente Einblendung mit Rohwerten aus Server
 * (Runner, Deepgram, Gliederung, Prüf-Queue, Claude-Aufrufe) und Browser (SSE, Aufnahmefenster).
 * Ein-/ausblenden mit der Taste N oder über das Menü „…“.
 */

const HISTORY = 60;

interface Sample {
  audioKbps: number;
  opsPerSec: number;
  lagSec: number;
  backlogSec: number;
}

export function NerdStats({ s }: { s: Snapshot }) {
  const on = useStore((x) => x.nerds);
  const toggle = useStore((x) => x.toggleNerds);
  // Gespeicherten Zustand nach dem ersten Rendern übernehmen (localStorage gibt es auf dem Server nicht)
  useEffect(() => {
    try {
      if (localStorage.getItem("nerds") === "1") toggle(true);
    } catch {}
  }, [toggle]);
  if (!on || s.session.source === "demo") return null;
  return <Panel s={s} close={() => toggle(false)} />;
}

function Panel({ s, close }: { s: Snapshot; close: () => void }) {
  const sid = s.session.id;
  const [d, setD] = useState<DebugInfo | null>(null);
  const [err, setErr] = useState("");
  const [rtt, setRtt] = useState<number | null>(null);
  const [hist, setHist] = useState<Sample[]>([]);
  const prev = useRef<{ at: number; bytes: number; ops: number } | null>(null);
  const playbackTime = useStore((x) => x.playbackTime);
  const connected = useStore((x) => x.connected);
  const rec = useRecorder(sid);
  const [, tick] = useState(0);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(`/api/sessions/${sid}/debug`, { cache: "no-store" });
        const info = (await res.json()) as DebugInfo;
        if (!alive) return;
        setRtt(performance.now() - t0);
        if (!res.ok) throw new Error((info as unknown as { error?: string }).error ?? `HTTP ${res.status}`);
        setErr("");
        setD(info);
        const p = prev.current;
        const ops = sseStats.ops + sseStats.interims;
        if (p) {
          const dt = Math.max(0.2, (info.now - p.at) / 1000);
          const sample: Sample = {
            audioKbps: ((info.audio.bytes - p.bytes) * 8) / 1000 / dt,
            opsPerSec: (ops - p.ops) / dt,
            lagSec: lagOf(info, s, useStore.getState().playbackTime),
            backlogSec: info.runner?.backlogSec ?? 0,
          };
          setHist((h) => [...h.slice(-(HISTORY - 1)), sample]);
        }
        prev.current = { at: info.now, bytes: info.audio.bytes, ops };
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : String(e));
      }
    };
    load();
    const t = setInterval(load, 1000);
    const t2 = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      alive = false;
      clearInterval(t);
      clearInterval(t2);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid]);

  const verdicts = countVerdicts(s);
  const last = hist[hist.length - 1];
  const r = d?.runner;
  const dg = r?.deepgram;

  return (
    <div
      role="dialog"
      aria-label="Statistiken für Nerds"
      className="fixed top-[calc(var(--hdr,56px)+12px)] left-3 z-40 max-h-[calc(var(--vh,100dvh)-var(--hdr,56px)-76px)] w-[min(42rem,calc(100vw-1.5rem))] overflow-y-auto rounded-md bg-black/80 p-3 font-mono text-[10.5px] leading-[1.45] text-white/90 shadow-2xl backdrop-blur-sm"
    >
      <button onClick={close} className="absolute top-1.5 right-1.5 rounded p-1 text-white/60 hover:bg-white/10 hover:text-white" title="Schließen (N)" aria-label="Statistiken schließen">
        <X size={12} />
      </button>
      {err && <Row k="Fehler" v={<span className="text-red-300">{err}</span>} />}

      <Row k="Folge / Status" v={`${sid} · ${s.session.source}/${s.session.mode} · ${s.session.status}${s.session.throttle ? ` · bremse=${s.session.throttle}` : ""}`} />
      <Row
        k="Verbindung"
        v={
          <>
            <Dot ok={connected} /> SSE {connected ? "verbunden" : "getrennt"} · {sseStats.connects}× verbunden · letzte Nachricht {ago(sseStats.lastEventAt)} · API-RTT {rtt === null ? "–" : `${Math.round(rtt)} ms`}
          </>
        }
      />
      <Row
        k="SSE-Verkehr"
        v={`${sseStats.ops} Ops · ${sseStats.interims} Zwischenstände · ${sseStats.pings} Pings · ${kb(sseStats.bytes)} · Snapshot ${kb(sseStats.snapshotBytes)}`}
      />
      <Row k="Op-Verarbeitung" v={`⌀ ${sseStats.applyMs.toFixed(2)} ms · max ${sseStats.applyMax.toFixed(1)} ms (Browser, ohne Rendern)`} />
      <Graph label="Ops/s" values={hist.map((h) => h.opsPerSec)} unit="/s" color="#7dd3fc" />

      <Sep />
      {s.session.source === "live" && (
        <>
          <Row
            k="Aufnahmefenster"
            v={
              rec ? (
                <>
                  <Dot ok={rec.recording && !rec.offline && !rec.error} /> {rec.recording ? "nimmt auf" : "bereit"} seit {ago(rec.since)} · Puffer {rec.buffered}
                  {rec.offline ? " · OFFLINE" : ""}
                  {rec.error ? ` · ${rec.error}` : ""}
                </>
              ) : (
                <>
                  <Dot ok={false} /> nicht offen
                </>
              )
            }
          />
          <Row k="Audio rein" v={d ? `${d.audio.chunks} Stücke · ${kb(d.audio.bytes)} · ${last ? last.audioKbps.toFixed(1) : "–"} kbit/s · letztes ${msAgo(r?.lastAudioAgoMs)}` : "–"} />
          <Graph label="Audio" values={hist.map((h) => h.audioKbps)} unit=" kbit/s" color="#86efac" />
          <Row
            k="Deepgram-WS"
            v={
              dg ? (
                <>
                  <Dot ok={dg.open && !dg.closed} /> {dg.closed ? "geschlossen" : dg.open ? "offen" : "verbindet …"} · {dur(dg.uptimeMs)} · gesendet {dg.sentChunks} · Warteschlange {dg.queued}
                </>
              ) : (
                "keine Live-Verbindung"
              )
            }
          />
          {dg && (
            <Row
              k="Deepgram-Antworten"
              v={`${dg.msgs} Nachr. · ${dg.finals} final · ${dg.interims} vorläufig · ${dg.utteranceEnds} Satzenden · offene Wörter ${dg.pendingWords} · KeepAlive ${dg.keepAlives} · letzte ${msAgo(dg.lastMsgAgoMs)}`}
            />
          )}
          <Sep />
        </>
      )}

      <Row k="Transkript" v={`${s.segments.length} Abschnitte · bis ${fmtTime(s.segments[s.segments.length - 1]?.end ?? 0)} · ${s.speakers.length} Stimmen`} />
      <Row
        k="Gliederung"
        v={
          r ? (
            <>
              {r.analyzingForMs !== null ? <span className="text-amber-300">läuft seit {dur(r.analyzingForMs)}</span> : r.busy ? "beschäftigt" : "wartet"} · Fenster {r.window} s · Rückstau {r.backlogSegments} Abschn. / {r.backlogSec} s · letzte vor {msAgo(r.lastAnalysisAgoMs)}
              {r.retryInMs !== null && <span className="text-red-300"> · pausiert, neuer Versuch in {dur(r.retryInMs)}</span>}
              {r.gate !== null && ` · Gate ${fmtTime(r.gate)}`}
            </>
          ) : (
            "kein Runner aktiv"
          )
        }
      />
      <Row
        k="Analysiert bis"
        v={`${fmtTime(s.session.analyzedUntil ?? 0)} · Rückstand ${last ? `${Math.round(last.lagSec)} s` : "–"}${s.session.source === "episode" ? ` · Player ${fmtTime(playbackTime)}` : ""}`}
      />
      <Graph label="Rückstand" values={hist.map((h) => h.lagSec)} unit=" s" color="#fcd34d" />
      {d && d.analyses.length > 0 && (
        <Row
          k="Letzte Gliederungen"
          v={
            <span className="flex flex-wrap gap-x-2">
              {d.analyses.slice(-8).map((a, i) => (
                <span key={i} className={a.error ? "text-red-300" : ""} title={a.error ?? `${a.segments} Abschnitte, ${Math.round(a.audioSec)} s Audio`}>
                  {(a.ms / 1000).toFixed(1)}s/{Math.round(a.audioSec)}s
                </span>
              ))}
            </span>
          }
        />
      )}
      <Row k="Baum" v={`${s.topics.length} Themen · ${s.aspects.length} Unterthemen · ${s.claims.length} Aussagen`} />
      <Row k="Urteile" v={Object.entries(verdicts).map(([k, n]) => `${k} ${n}`).join(" · ") || "–"} />

      <Sep />
      {d && (
        <>
          <Row
            k="Prüf-Queue"
            v={`global ${d.queue.running}/${d.queue.parallel} aktiv, ${d.queue.waiting} wartend · diese Folge ${d.queue.mine.length} aktiv${d.queue.mine.length ? ` (${d.queue.mine.map((m) => dur(m.ms)).join(", ")})` : ""}, ${d.queue.mineWaiting} wartend`}
          />
          {d.research !== null && <Row k="Recherche" v={`läuft seit ${dur(d.research)}`} />}
          <Row
            k="Prüfregeln"
            v={`Schwelle ${d.settings.threshold} → effektiv ${d.settings.effectiveThreshold}${d.settings.forceFast ? " · nur Sonnet (Bremse)" : ""} · ${d.settings.checkQuality} · ${d.settings.llmProvider === "opencode" ? `Free (${d.settings.opencodeModel ?? "OpenCode"})` : d.settings.llmProvider === "claude-cli" || d.settings.useSubscription ? "über Abo" : "über API"}`}
          />
          <Row k="Claude-Kosten" v={`${usd(d.settings.claudeUsd)} von ${usd(d.settings.throttleUsd)} (Bremse) · Folge gesamt ${usd(s.session.costUsd)}`} />
          <div className="mt-1 text-white/50">Claude-Aufrufe (neueste zuerst)</div>
          <div className="mt-0.5 grid grid-cols-[auto_auto_auto_auto_auto_1fr] gap-x-2">
            {d.calls.length === 0 && <span className="col-span-6 text-white/40">noch keine seit Serverstart</span>}
            {[...d.calls].reverse().slice(0, 10).map((c, i) => (
              <Call key={i} c={c} now={d.now} />
            ))}
          </div>
          <Sep />
          <Row k="Server" v={`Node ${d.server.node} · läuft ${dur(d.server.uptimeMs)} · RSS ${d.server.rssMb} MB · Heap ${d.server.heapMb} MB · ${d.server.sseClients} SSE-Abonnent(en)`} />
        </>
      )}
    </div>
  );
}

function Call({ c, now }: { c: DebugInfo["calls"][number]; now: number }) {
  const cls = c.error ? "text-red-300" : "";
  const model = c.models.map((m) => m.replace("claude-", "").replace(/-\d+(-\d+)?/, "").replace(" (Abo)", "")).join("+") || "–";
  return (
    <>
      <span className="text-white/50">{msAgo(now - c.at)}</span>
      <span className={cls}>{c.purpose}</span>
      <span>{model}</span>
      <span className={c.via.includes("Abo") ? "text-violet-300" : ""}>{c.via}</span>
      <span className="text-right">{c.ms === null ? "–" : `${(c.ms / 1000).toFixed(1)}s`}</span>
      <span className={`truncate ${cls}`} title={c.error}>
        {c.error ? c.error : `${num(c.tokens)} tok${c.searches ? ` · ${c.searches} Suchen` : ""} · ${usd(c.usd)}`}
      </span>
    </>
  );
}

/** Wie weit liegt die Gliederung hinter dem Gehörten bzw. dem Player? */
function lagOf(d: DebugInfo, s: Snapshot, playbackTime: number) {
  const analyzed = d.session.analyzedUntil ?? 0;
  const ref = s.session.source === "episode" && s.session.mode !== "complete" ? playbackTime : s.segments[s.segments.length - 1]?.end ?? 0;
  return Math.max(0, ref - analyzed);
}

function countVerdicts(s: Snapshot) {
  const out: Record<string, number> = {};
  for (const c of s.claims) out[c.verdict] = (out[c.verdict] ?? 0) + 1;
  return out;
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-2 pr-4">
      <span className="text-right text-white/55">{k}</span>
      <span className="min-w-0 break-words">{v}</span>
    </div>
  );
}

function Sep() {
  return <div className="my-1.5 border-t border-white/10" />;
}

function Dot({ ok }: { ok: boolean }) {
  return <span className={`mr-0.5 inline-block size-1.5 rounded-full align-middle ${ok ? "bg-green-400" : "bg-red-400"}`} />;
}

/** Mini-Verlauf der letzten 60 Sekunden, wie die Netzwerk-Grafik bei YouTube. */
function Graph({ label, values, unit, color }: { label: string; values: number[]; unit: string; color: string }) {
  // Feste Zeichenfläche, die per viewBox auf die verfügbare Breite gestreckt wird
  const w = 300;
  const h = 18;
  const max = Math.max(1e-6, ...values);
  const step = w / (HISTORY - 1);
  const off = (HISTORY - values.length) * step;
  const pts = values.map((v, i) => `${(off + i * step).toFixed(1)},${(h - (v / max) * (h - 1)).toFixed(1)}`).join(" ");
  const cur = values[values.length - 1];
  const fmt = (n: number) => (n < 10 ? n.toFixed(1) : String(Math.round(n)));
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-center gap-x-2 pr-4">
      <span className="text-right text-white/55">{label}</span>
      <span className="flex min-w-0 items-center gap-2">
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="h-[18px] min-w-0 flex-1 rounded-sm bg-white/5" aria-hidden>
          {values.length > 1 && <polyline points={pts} fill="none" stroke={color} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />}
        </svg>
        <span className="w-[9.5rem] shrink-0 whitespace-nowrap text-white/70 tabular-nums">
          {cur === undefined ? "–" : `${fmt(cur)}${unit}`} <span className="text-white/40">max {fmt(max)}</span>
        </span>
      </span>
    </div>
  );
}

const kb = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${(b / 1e3).toFixed(1)} kB`);
const num = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const usd = (n: number) => `${n.toFixed(n < 0.1 && n > 0 ? 3 : 2)} $`;
function dur(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}
const msAgo = (ms: number | null | undefined) => (ms === null || ms === undefined ? "–" : dur(ms));
const ago = (t: number) => (t ? dur(Date.now() - t) : "–");
