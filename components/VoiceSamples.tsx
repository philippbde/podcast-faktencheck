import { useEffect, useRef, useState } from "react";
import { AudioLines, ChevronRight, Play, Square } from "lucide-react";
import { fmtTime } from "@/lib/tree";
import type { Segment, Session, Speaker } from "@/lib/types";
import { monogram, playSample, previewSource } from "@/lib/voice-samples";

export function Monogram({ person, small = false }: { person: Speaker; small?: boolean }) {
  const color = `var(--sp${person.color % 4})`;
  return (
    <span aria-hidden className={`inline-grid shrink-0 place-items-center rounded-full font-bold tracking-tight ${small ? "size-6 text-[10px]" : "size-8 text-xs"}`}
      style={{ color: `color-mix(in oklab, ${color} 76%, var(--ink))`, background: `color-mix(in oklab, ${color} 14%, var(--surface))` }}>
      {monogram(person)}
    </span>
  );
}

export function useVoicePreview(session?: Session) {
  const [active, setActive] = useState<string>();
  const [error, setError] = useState(false);
  const stop = useRef<ReturnType<typeof playSample> | null>(null);
  const src = session && previewSource(session);
  const offset = session?.audioOffset ?? 0;
  useEffect(() => () => { stop.current?.(); }, [src, offset]);
  function toggle(segment: Segment) {
    stop.current?.();
    setError(false);
    if (!src || active === segment.id) return;
    const url = new URL(src, document.baseURI).href;
    const player = Array.from(document.querySelectorAll("audio")).find(a => a.src === url || a.currentSrc === url);
    if (!player) return setError(true);
    setActive(segment.id);
    stop.current = playSample(player, segment, offset, failed => {
      setActive(undefined);
      setError(failed);
      stop.current = null;
    });
  }
  return { active, error, toggle, available: !!src, stop: () => stop.current?.() };
}

type Preview = ReturnType<typeof useVoicePreview>;

export function Listen({ preview, segment, label, withTime = false }: {
  preview: Preview; segment: Segment; label: string; withTime?: boolean;
}) {
  if (!preview.available || segment.end <= segment.start) return null;
  const on = preview.active === segment.id;
  const hint = on ? "Hörprobe stoppen" : `${label} ab ${fmtTime(segment.start)} probehören`;
  return (
    <button type="button" aria-label={hint} title={hint} aria-pressed={on}
      onClick={() => preview.toggle(segment)}
      className={`inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-full text-xs font-medium tabular-nums ${withTime ? "px-2.5" : ""} ${on ? "bg-accent text-white" : "bg-accent/10 text-accent hover:bg-accent/20"}`}>
      {on ? <Square size={11} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
      {withTime && (on ? "Stopp" : fmtTime(segment.start))}
    </button>
  );
}

export function VoiceExample({ samples, preview, person, jump }: {
  samples: Segment[]; preview: Preview; person: Speaker; jump: (sample: Segment) => void;
}) {
  const [index, setIndex] = useState(0);
  const sample = samples[index % samples.length];
  if (!sample) return null;
  const name = person.name || person.label;
  return (
    <div className="mt-2 flex items-center gap-2">
      <Listen preview={preview} segment={sample} label={name} />
      <button type="button" className="min-w-0 flex-1 text-left text-xs leading-relaxed text-ink-2 hover:text-accent"
        title={preview.available ? "Folge ab dieser Stelle abspielen" : "Im Transkript zeigen"}
        onClick={() => { preview.stop(); jump(sample); }}>
        <span className="line-clamp-2 [overflow-wrap:anywhere]">
          <span className="mr-1.5 font-medium text-accent tabular-nums">{fmtTime(sample.start)}</span>
          „{sample.text}“
        </span>
      </button>
      {samples.length > 1 && <button type="button" className="tool shrink-0" title="Andere Stelle" aria-label={`Andere Stelle von ${name}`}
        onClick={() => { preview.stop(); setIndex((index + 1) % samples.length); }}>
        <ChevronRight size={16} />
      </button>}
    </div>
  );
}

export function PreviewHint({ preview }: { preview: Preview }) {
  if (preview.error) return <p role="alert" className="text-xs text-bad">Hörprobe nicht verfügbar.</p>;
  return preview.available && (
    <p className="flex items-center gap-1.5 text-xs text-ink-2">
      <AudioLines size={14} className="shrink-0 text-accent" /> Bis zu 7 Sekunden probehören. Deine Hörposition bleibt erhalten.
    </p>
  );
}
