"use client";
/**
 * Skin „Studio“ (Einstellungen → Allgemein): illustrierte Darstellung aus echten Daten.
 * Band der Folge über dem Player, Stimmen als Kleckse mit Kringel aus dem Sprechrhythmus,
 * Abo-Auslastung als Ringe. Im Skin „Klassisch“ rendert hier nichts.
 */
import { Pause, Play, Square, Volume2, VolumeX } from "lucide-react";
import { useEffect, useState, type RefObject } from "react";
import { useAppearance } from "./ui/Appearance";
import { useStore } from "@/lib/store";
import { fmtTime } from "@/lib/tree";
import { monogram } from "@/lib/voice-samples";
import type { Segment, Snapshot, Speaker, Verdict } from "@/lib/types";

export function useStudio() {
  return useAppearance()[0].skin === "studio";
}

const VERDICT_LABEL: Partial<Record<Verdict, string>> = {
  false: "Falsch", misleading: "Irreführend", partly: "Teilweise richtig", unsupported: "Unbelegt", true: "Stimmt",
};

/** Gesprächsabschnitte des Bands: Unterthemen ab ihrer ersten Aussage, dicht aufeinanderfolgende zusammengefasst. */
export function bandBlocks(s: Snapshot, duration: number) {
  const starts = s.aspects.flatMap((a) => {
    const own = s.claims.filter((c) => c.aspectId === a.id);
    return own.length ? [{ title: a.title, start: Math.min(...own.map((c) => c.start)), n: own.length }] : [];
  }).sort((a, b) => a.start - b.start);
  const blocks: { title: string; start: number; end: number; n: number }[] = [];
  for (const b of starts) {
    const last = blocks.at(-1);
    if (last && b.start - last.start < 20) { last.n += b.n; continue; }
    blocks.push({ ...b, end: duration });
  }
  blocks.forEach((b, i) => { b.end = blocks[i + 1]?.start ?? duration; });
  if (blocks[0]) blocks[0].start = 0;
  return blocks;
}

/** Player im Skin „Studio“: eine Zeile, das Band der Folge ist die einzige Zeitleiste. */
export function StudioBand({ s, audio }: { s: Snapshot; audio: RefObject<HTMLAudioElement | null> }) {
  const played = useStore((x) => x.playbackTime);
  const seekTo = useStore((x) => x.seekTo);
  const [drag, setDrag] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    const a = audio.current;
    if (!a) return;
    const sync = () => { setPlaying(!a.paused); setMuted(a.muted); };
    sync();
    const evs = ["play", "pause", "ended", "volumechange"] as const;
    evs.forEach((e) => a.addEventListener(e, sync));
    return () => evs.forEach((e) => a.removeEventListener(e, sync));
  }, [audio]);
  const offset = s.session.audioOffset ?? 0;
  const duration = Math.max(1, ...s.segments.map((x) => x.end));
  const time = drag ?? played;
  const pct = (t: number) => `${Math.min(100, Math.max(0, (t / duration) * 100))}%`;
  const blocks = bandBlocks(s, duration);
  // Farbe nur für das, was nicht stimmt
  const wrong = s.claims.filter((c) => c.verdict === "false");
  const jump = (t: number) => { const a = audio.current; if (a) a.currentTime = Math.max(0, t + offset); useStore.getState().setPlaybackTime(t); };
  const toggle = () => { const a = audio.current; if (a) void (a.paused ? a.play().catch(() => {}) : a.pause()); };
  const at = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.min(duration, Math.max(0, ((e.clientX - r.left) / r.width) * duration));
  };
  return (
    <div className="studio-player">
      <button type="button" className="studio-btn" onClick={toggle} aria-label={playing ? "Pause" : "Abspielen"}>
        {playing ? <Pause size={14} fill="currentColor" strokeWidth={0} /> : <Play size={14} fill="currentColor" strokeWidth={0} />}
      </button>
      <span className="studio-time">{fmtTime(time)}</span>
      <div className="studio-track" role="slider" tabIndex={0} aria-label="Stelle in der Folge"
        aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)} aria-valuetext={fmtTime(time)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") jump(Math.min(duration, played + 15));
          if (e.key === "ArrowLeft") jump(Math.max(0, played - 15));
          if (e.key === " ") { e.preventDefault(); toggle(); }
        }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDrag(at(e)); }}
        onPointerMove={(e) => { if (drag !== null) setDrag(at(e)); }}
        onPointerUp={(e) => { if (drag !== null) jump(at(e)); setDrag(null); }}
        onPointerCancel={() => setDrag(null)}>
        <div className="studio-rail">
          <div className="studio-played" style={{ width: pct(time) }} />
          {s.segments.filter((x) => x.kind === "advertisement").map((x) => (
            <div key={x.id} className="studio-ad" style={{ left: pct(x.start), width: pct(Math.max(x.end - x.start, duration / 400)) }} />
          ))}
          {blocks.slice(1).map((b, i) => <div key={i} className="studio-cut" style={{ left: pct(b.start) }} />)}
        </div>
        {blocks.map((b, i) => (
          <div key={i} className="studio-zone" style={{ left: pct(b.start), width: pct(b.end - b.start) }}
            title={`${fmtTime(b.start)}–${fmtTime(b.end)} · ${b.title}`} />
        ))}
        {wrong.map((c) => (
          <button key={c.id} type="button" tabIndex={-1} className="studio-mark" style={{ left: pct(c.start) }}
            title={`${fmtTime(c.start)} · Falsch: ${c.text}`}
            onPointerDown={(e) => e.stopPropagation()} onClick={() => seekTo(c.start)} />
        ))}
        <div className="studio-head" style={{ left: pct(time) }} />
      </div>
      <span className="studio-time is-total">{fmtTime(duration)}</span>
      <button type="button" className="studio-btn" onClick={() => { const a = audio.current; if (a) a.muted = !a.muted; }} aria-label={muted ? "Ton an" : "Stumm"}>
        {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
      </button>
    </div>
  );
}

/** Kringel aus dem Sprechrhythmus: fünf Schlaufen, schnelle Passagen eng und hoch, Pausen weit und flach. */
export function squiggle(words: number[] = []) {
  const w = words.slice(0, 40);
  const gaps = w.slice(1).map((t, i) => t - w[i]).filter((g) => g > 0);
  if (gaps.length < 5) return "M4 24 C20 14 34 34 50 24 S 70 18 74 24";
  const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const n = 5, chunk = Math.floor(gaps.length / n);
  const ratios = Array.from({ length: n }, (_, i) => {
    const g = gaps.slice(i * chunk, (i + 1) * chunk);
    return g.reduce((a, b) => a + b, 0) / Math.max(1, g.length) / avg;
  });
  const total = ratios.reduce((a, b) => a + b, 0);
  let x = 4, d = "M4 24";
  for (const r of ratios) {
    const width = (66 * r) / total, h = Math.max(8, Math.min(16, 16 / r));
    d += ` C${x + width * 0.9} 24 ${x + width * 1.05} ${24 - h} ${x + width * 0.55} ${24 - h} C${x + width * 0.05} ${24 - h} ${x + width * 0.2} 24 ${x + width} 24`;
    x += width;
  }
  return d;
}

/** Stimmen als ruhige Zeilen: Monogramm, kleiner Kringel aus dem Sprechrhythmus, Sprechzeit, Probehören. */
export function VoiceBlobs({ speakers, samples, active, canPlay, play, pick }: {
  speakers: Speaker[];
  samples: Map<string, Segment[]>;
  active?: string;
  canPlay: boolean;
  play: (segment: Segment) => void;
  pick: (speaker: Speaker) => void;
}) {
  const shown = speakers.filter((sp) => samples.get(sp.id)?.length);
  if (!shown.length) return null;
  return (
    <ul className="studio-voices">
      {shown.map((sp) => {
        const own = samples.get(sp.id)!;
        const on = !!active && own.some((x) => x.id === active);
        const talk = own.reduce((n, x) => n + x.end - x.start, 0);
        return (
          <li key={sp.id} className={`studio-voice ${on ? "is-on" : ""}`}>
            <button type="button" className="studio-voice-main" onClick={() => pick(sp)} title={`${sp.name || sp.label} benennen`}>
              <span className="studio-mono">{monogram(sp)}</span>
              <span className="studio-vname">{sp.name || sp.label}</span>
              <svg viewBox="0 0 74 36" aria-hidden className="studio-squiggle"><path d={squiggle(own[0].words)} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></svg>
              <span className="studio-vmeta">{Math.max(1, Math.round(talk / 60))} Min.</span>
            </button>
            {canPlay && (
              <button type="button" className="studio-play" onClick={() => play(own[0])}
                aria-label={on ? "Hörprobe stoppen" : `${sp.name || sp.label} probehören`}>
                {on ? <Square size={9} fill="currentColor" /> : <Play size={10} fill="currentColor" />}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Abo-Auslastung als kleine Ringe in einer Zeile. */
export function QuotaRings({ rings }: { rings: { label: string; percent: number | null; blocked: boolean; note?: string }[] }) {
  const c = 2 * Math.PI * 9;
  return (
    <div className="studio-rings">
      {rings.map((r) => {
        const p = Math.min(100, r.percent ?? 0);
        const hot = r.blocked || p >= 90;
        return (
          <div key={r.label} className="studio-ring" title={r.note}>
            <svg viewBox="0 0 24 24" aria-hidden>
              <circle cx="12" cy="12" r="9" fill="none" stroke="var(--fill)" strokeWidth="3" />
              {r.percent !== null && <circle cx="12" cy="12" r="9" fill="none" stroke={hot ? "var(--bad)" : "var(--ink-2)"} strokeWidth="3" strokeLinecap="round" strokeDasharray={`${(c * p) / 100} ${c}`} transform="rotate(-90 12 12)" />}
            </svg>
            <span className="studio-ring-label">{r.label}</span>
            <b className={hot ? "text-bad" : ""}>{r.blocked ? "Voll" : r.percent === null ? "–" : `${r.percent} %`}</b>
            {r.note && <small>{r.note}</small>}
          </div>
        );
      })}
    </div>
  );
}
