"use client";
/**
 * Skin „Studio“ (Einstellungen → Allgemein): illustrierte Darstellung aus echten Daten.
 * Band der Folge über dem Player, Stimmen als Kleckse mit Kringel aus dem Sprechrhythmus,
 * Abo-Auslastung als Ringe. Im Skin „Klassisch“ rendert hier nichts.
 */
import { Play, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { useAppearance } from "./ui/Appearance";
import { verdictColor } from "./Verdict";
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

export function StudioBand({ s }: { s: Snapshot }) {
  const studio = useStudio();
  const played = useStore((x) => x.playbackTime);
  const seekTo = useStore((x) => x.seekTo);
  const [drag, setDrag] = useState<number | null>(null);
  // In der festen Kopfleiste: beim Lesen schrumpft das Band auf eine schmale Leiste
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const onScroll = () => setCompact(window.scrollY > 40);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  if (!studio || !s.segments.length) return null;
  const duration = Math.max(1, ...s.segments.map((x) => x.end));
  const time = drag ?? played;
  const pct = (t: number) => `${Math.min(100, Math.max(0, (t / duration) * 100))}%`;
  const blocks = bandBlocks(s, duration);
  const current = blocks.find((b) => time >= b.start && time < b.end);
  const checked = s.claims.filter((c) => VERDICT_LABEL[c.verdict]);
  const heard = checked.filter((c) => c.start <= time);
  const wrong = heard.filter((c) => c.verdict === "false").length;
  const disputed = heard.filter((c) => c.verdict === "partly" || c.verdict === "misleading").length;
  // Punkte gleicher Stelle stapeln sich nach oben
  const lanes = new Map<number, number>();
  const dots = checked.map((c) => {
    const slot = Math.round((c.start / duration) * 110);
    const lane = lanes.get(slot) ?? 0;
    lanes.set(slot, lane + 1);
    return { c, lane };
  }).filter((d) => d.lane < 4);
  const at = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.min(duration, Math.max(0, ((e.clientX - r.left) / r.width) * duration));
  };
  const ticks = Array.from({ length: Math.floor(duration / 600) + 1 }, (_, i) => i * 600).filter((t) => duration - t > 120);
  return (
    <section aria-label="Verlauf der Folge" className={`studio-band card mx-auto mt-1 max-w-[1600px] ${compact ? "is-compact" : ""}`}>
      <div className="studio-dots" aria-hidden>
        {dots.map(({ c, lane }) => (
          <button key={c.id} type="button" tabIndex={-1} className={`studio-dot ${c.start > time ? "is-later" : ""}`}
            style={{ left: pct(c.start), bottom: 4 + lane * 9, background: verdictColor(c.verdict) }}
            title={`${fmtTime(c.start)} · ${VERDICT_LABEL[c.verdict]}: ${c.text}`}
            onClick={() => seekTo(c.start)} />
        ))}
      </div>
      <div className="studio-track" role="slider" tabIndex={0} aria-label="Stelle in der Folge"
        aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)} aria-valuetext={fmtTime(time)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") seekTo(Math.min(duration, played + 15));
          if (e.key === "ArrowLeft") seekTo(Math.max(0, played - 15));
        }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDrag(at(e)); }}
        onPointerMove={(e) => { if (drag !== null) setDrag(at(e)); }}
        onPointerUp={(e) => { if (drag !== null) seekTo(at(e)); setDrag(null); }}
        onPointerCancel={() => setDrag(null)}>
        {blocks.map((b, i) => (
          <div key={i} className="studio-block" style={{ left: pct(b.start), width: pct(b.end - b.start), background: `var(--band-${i % 5})` }}
            title={`${fmtTime(b.start)}–${fmtTime(b.end)} · ${b.title} · ${b.n} ${b.n === 1 ? "Aussage" : "Aussagen"}`}>
            <span>{b.title}</span>
          </div>
        ))}
        {s.segments.filter((x) => x.kind === "advertisement").map((x) => (
          <div key={x.id} className="studio-ad" style={{ left: pct(x.start), width: pct(Math.max(x.end - x.start, duration / 400)) }} title="Werbung" />
        ))}
        <div className="studio-later" style={{ left: pct(time) }} />
        <div className="studio-head" style={{ left: pct(time) }}><span /></div>
      </div>
      <div className="studio-ticks" aria-hidden>
        {ticks.map((t) => <span key={t} style={{ left: pct(t) }}>{fmtTime(t)}</span>)}
        <span style={{ left: "100%" }}>{fmtTime(duration)}</span>
      </div>
      <p className="studio-now">
        <strong>{current?.title ?? s.session.title}</strong>
        <span>Gehört bis {fmtTime(time)} von {fmtTime(duration)} · {heard.length} {heard.length === 1 ? "Aussage" : "Aussagen"} geprüft
          {wrong ? `, ${wrong} falsch` : ""}{disputed ? `, ${disputed} strittig` : ""}</span>
      </p>
    </section>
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

const SHAPES = ["58% 42% 55% 45% / 52% 48% 52% 48%", "46% 54% 42% 58% / 55% 45% 55% 45%", "52% 48% 60% 40% / 45% 55% 45% 55%", "42% 58% 50% 50% / 50% 50% 46% 54%"];

/** Stimmen wie eine Stimmenauswahl: Klecks, Kringel, Probehören, Name. */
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
    <div className="studio-voices">
      {shown.map((sp, i) => {
        const sample = samples.get(sp.id)![0];
        const on = !!active && samples.get(sp.id)!.some((x) => x.id === active);
        const talk = samples.get(sp.id)!.reduce((n, x) => n + x.end - x.start, 0);
        return (
          <div key={sp.id} className="studio-voice">
            <button type="button" className={`studio-blob ${on ? "is-on" : ""}`} style={{ borderRadius: SHAPES[i % 4] }}
              onClick={() => pick(sp)} title={`${sp.name || sp.label} benennen`}>
              <span className="studio-mono" style={{ color: `var(--sp${sp.color % 4})` }}>{monogram(sp)}</span>
              <svg viewBox="0 0 74 36" aria-hidden><path d={squiggle(sample.words)} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
            </button>
            {canPlay && (
              <button type="button" className={`studio-play ${on ? "is-on" : ""}`} onClick={() => play(sample)}
                aria-label={on ? "Hörprobe stoppen" : `${sp.name || sp.label} probehören`}>
                {on ? <Square size={10} fill="currentColor" /> : <Play size={11} fill="currentColor" />}
              </button>
            )}
            <span className="studio-vname">{sp.name || sp.label}</span>
            <span className="studio-vmeta">{Math.max(1, Math.round(talk / 60))} Min.</span>
          </div>
        );
      })}
    </div>
  );
}

/** Abo-Auslastung als Ringe. */
export function QuotaRings({ rings }: { rings: { label: string; percent: number | null; blocked: boolean; note?: string }[] }) {
  const c = 2 * Math.PI * 40;
  return (
    <div className="studio-rings">
      {rings.map((r) => {
        const p = Math.min(100, r.percent ?? 0);
        const hot = r.blocked || p >= 90;
        return (
          <div key={r.label} className="studio-ring">
            <div className="studio-ring-dial">
              <svg viewBox="0 0 96 96" aria-hidden>
                <circle cx="48" cy="48" r="40" fill="none" stroke="var(--fill)" strokeWidth="8" />
                {r.percent !== null && <circle cx="48" cy="48" r="40" fill="none" stroke={hot ? "var(--bad)" : "var(--accent)"} strokeWidth="8" strokeLinecap="round" strokeDasharray={`${(c * p) / 100} ${c}`} />}
              </svg>
              <span><b>{r.blocked ? "Voll" : r.percent === null ? "–" : `${r.percent} %`}</b><small>{r.percent === null ? "kein Wert" : "belegt"}</small></span>
            </div>
            <strong>{r.label}</strong>
            {r.note && <small>{r.note}</small>}
          </div>
        );
      })}
    </div>
  );
}
