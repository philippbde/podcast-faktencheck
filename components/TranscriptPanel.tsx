"use client";
import { ArrowDownToLine, X } from "lucide-react";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Snapshot } from "@/lib/types";
import { claimsOfAspect, claimsOfTopic, fmtTime, speakerName } from "@/lib/tree";
import { isFresh, useStore } from "@/lib/store";
import { paths, resolvePath, useGo, useLevel } from "@/lib/nav";
import { verdictColor } from "./Verdict";

export function TranscriptPanel({ s, onClose }: { s: Snapshot; onClose?: () => void }) {
  const sid = useParams<{ id: string }>().id;
  const level = useLevel();
  const { mergedInto, seek, fresh } = useStore();
  const go = useGo();
  const box = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [flashId, setFlashId] = useState<string | null>(null);

  const p = resolvePath(s, level, mergedInto);
  const scopeClaims = useMemo(() => {
    if (level.kind === "claim" && p.claim) return [p.claim];
    if (level.kind === "aspect" && p.aspect) return claimsOfAspect(s, p.aspect.id);
    if (level.kind === "topic" && p.topic) return claimsOfTopic(s, p.topic.id);
    return [];
  }, [s, level.kind, p.claim, p.aspect, p.topic]);

  const claimBySeg = useMemo(() => {
    const m = new Map<string, (typeof s.claims)[number]>();
    for (const c of s.claims) if (c.segmentId) m.set(c.segmentId, c);
    return m;
  }, [s.claims]);
  const inScope = useMemo(() => new Set(scopeClaims.map((c) => c.segmentId)), [scopeClaims]);
  const activeSeg = level.kind === "claim" ? p.claim?.segmentId : null;

  const auto = useRef(0);
  const toEnd = (smooth = false) => {
    const b = box.current;
    if (!b) return;
    auto.current = Date.now();
    b.scrollTo({ top: b.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };
  const scrollTo = (segId: string | null | undefined, smooth = true) => {
    if (!segId || !box.current) return;
    auto.current = Date.now();
    const el = box.current.querySelector<HTMLElement>(`[data-seg="${segId}"]`);
    if (el) box.current.scrollTo({ top: el.offsetTop - box.current.clientHeight / 3, behavior: smooth ? "smooth" : "auto" });
  };

  const live = s.session.source === "live" && s.session.status === "running";

  // Bei Ebenenwechsel: Fakt-Detail zeigt seine Stelle. Live folgen alle anderen Ebenen dem Gespräch,
  // sonst springt das Transkript zur ersten markierten Stelle.
  const scopeKey = scopeClaims.map((c) => c.id).join();
  useEffect(() => {
    if (activeSeg) (setFollow(false), scrollTo(activeSeg));
    else if (scopeClaims[0] && !live) (setFollow(false), scrollTo(scopeClaims[0].segmentId));
    else (setFollow(true), toEnd());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, activeSeg]);

  // Sprung per Zeitstempel
  useEffect(() => {
    if (!seek) return;
    const seg = [...s.segments].reverse().find((x) => x.start <= seek.t + 0.5) ?? s.segments[0];
    if (seg) {
      setFollow(false);
      scrollTo(seg.id);
      setFlashId(seg.id);
      setTimeout(() => setFlashId(null), 1900);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seek?.n]);

  // Live: am Ende bleiben, solange der Nutzer nicht hochscrollt
  const last = s.segments.at(-1)?.id;
  const [unseen, setUnseen] = useState(0);
  useEffect(() => {
    if (follow) toEnd(true);
    else if (last) setUnseen((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last]);
  useEffect(() => {
    if (follow) toEnd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.interim?.text]);
  useEffect(() => {
    if (follow) setUnseen(0);
  }, [follow]);
  // Selbst gescrollt: unten = mitlaufen, weiter oben = Lesen, nicht stören
  const userAt = useRef(0);
  const hover = useRef(false);
  const onScroll = () => {
    const b = box.current;
    if (!b || Date.now() - auto.current < 700) return;
    userAt.current = Date.now();
    setFollow(b.scrollHeight - b.scrollTop - b.clientHeight < 60);
  };
  const resume = () => {
    setFollow(true);
    toEnd(true);
  };
  // Esc: zurück ins Mitlaufen (die Ebene darüber öffnet SessionShell)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target instanceof HTMLInputElement)) resume();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Live und nicht im Fakt-Detail: nach 10 s ohne Scrollen (und Maus nicht über dem Transkript) wieder mitlaufen
  useEffect(() => {
    if (follow || !live || activeSeg) return;
    const t = setInterval(() => {
      if (!hover.current && Date.now() - userAt.current > 10_000 && Date.now() - auto.current > 10_000) resume();
    }, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow, live, activeSeg]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div>
          <div className="text-[13px] font-semibold">Transkript</div>
          <div className="text-[11px] text-ink-3">
            {scopeClaims.length ? `${scopeClaims.length} Stelle${scopeClaims.length === 1 ? "" : "n"} markiert` : `${s.segments.length} Abschnitte`}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => {
              setFollow(true);
              toEnd(true);
            }}
            className="rounded-md p-1.5 text-ink-3 hover:bg-surface-2 hover:text-ink"
            title="Zum Ende springen"
          >
            <ArrowDownToLine size={15} />
          </button>
          {onClose && (
            <button onClick={onClose} className="rounded-md p-1.5 text-ink-3 hover:bg-surface-2 hover:text-ink" title="Transkript schließen">
              <X size={15} />
            </button>
          )}
        </div>
      </div>
      <div
        ref={box}
        className="relative flex-1 space-y-0.5 overflow-y-auto px-2 py-2 scrollbar-thin"
        onScroll={onScroll}
        onMouseEnter={() => (hover.current = true)}
        onMouseLeave={() => (hover.current = false)}
      >
        {s.segments.map((x) => {
          const c = claimBySeg.get(x.id);
          const hl = inScope.has(x.id);
          const sp = s.speakers.find((y) => y.id === x.speakerId);
          const dimmed = scopeClaims.length > 0 && !hl;
          return (
            <div
              key={x.id}
              data-seg={x.id}
              onClick={() => c && go(paths.claim(sid, c.id), "jump")}
              className={`relative rounded-lg px-3 py-2 text-[13px] leading-relaxed transition ${c ? "cursor-pointer hover:bg-surface-2" : ""} ${x.id === activeSeg ? "bg-accent/10" : hl ? "bg-surface-2/80" : ""} ${dimmed ? "opacity-55" : ""} ${flashId === x.id ? "flash" : ""} ${isFresh(fresh, x.id) ? "is-fresh" : ""}`}
            >
              {c && <span className="absolute top-2.5 bottom-2.5 left-0.5 w-[3px] rounded-full" style={{ background: verdictColor(c.verdict) }} title="Enthält einen geprüften Fakt" />}
              <div className="mb-0.5 flex items-center gap-2 text-[11px]">
                <span className="font-semibold" style={{ color: `var(--sp${(sp?.color ?? 0) % 4})` }}>
                  {speakerName(s, x.speakerId)}
                </span>
                <span className="font-mono text-ink-3 tabular-nums">{fmtTime(x.start)}</span>
              </div>
              <div className={hl || !scopeClaims.length ? "text-ink" : "text-ink-2"}>{x.text}</div>
            </div>
          );
        })}
        {s.interim?.text && (
          <div className="rounded-lg px-3 py-2 text-[13px] leading-relaxed">
            <div className="mb-0.5 flex items-center gap-2 text-[11px]">
              <span className="font-semibold" style={{ color: `var(--sp${(s.speakers.find((y) => y.id === s.interim?.speakerId)?.color ?? 0) % 4})` }}>
                {s.interim.speakerId ? speakerName(s, s.interim.speakerId) : "…"}
              </span>
              <span className="size-1.5 animate-pulse rounded-full bg-bad" />
            </div>
            <div className="text-ink-2 italic">{s.interim.text}</div>
          </div>
        )}
        {s.segments.length === 0 && <div className="p-6 text-center text-sm text-ink-3">Noch nichts transkribiert.</div>}
        {!follow && live && (
          <button
            onClick={() => {
              setFollow(true);
              toEnd(true);
            }}
            className="sticky bottom-2 z-10 ml-auto mr-1 flex w-fit items-center gap-1.5 rounded-full bg-ink px-3 py-1.5 text-[11px] font-semibold text-bg shadow-lg"
          >
            <span className="size-1.5 animate-pulse rounded-full bg-bad" /> Live{unseen > 0 ? ` · ${unseen} neu` : ""} ↓
          </button>
        )}
      </div>
    </div>
  );
}
