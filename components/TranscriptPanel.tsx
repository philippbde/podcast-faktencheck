"use client";
import { ArrowDownToLine, Search, X } from "lucide-react";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Snapshot } from "@/lib/types";
import { claimsOfAspect, claimsOfTopic, fmtTime, followsPlayer, segmentSpeakerLabel, speakerName } from "@/lib/tree";
import { effectiveView, isFresh, useStore } from "@/lib/store";
import { playbackAt, spokenText } from "@/lib/playback";
import { paths, resolvePath, useGo, useLevel } from "@/lib/nav";
import { verdictColor } from "./Verdict";
import { saveAudioOffset } from "./Runtime";

export function TranscriptPanel({ s, onClose }: { s: Snapshot; onClose?: () => void }) {
  const sid = useParams<{ id: string }>().id;
  const level = useLevel();
  const { mergedInto, seek, fresh } = useStore();
  const go = useGo();
  const playbackTime = useStore((x) => x.playbackTime);
  const view = useStore((x) => x.view);
  const playback = followsPlayer(s) && effectiveView(s, view) === "live";
  const syncPick = useStore((x) => x.syncPick);
  // Beim Abgleichen alle Absätze zeigen, damit man auch den gerade hörbaren findet, wenn das Transkript hinterherhängt
  const upToPlayer = playback && level.kind === "session" && !syncPick;
  const segments = upToPlayer ? s.segments.filter(seg => seg.start <= playbackTime) : s.segments;
  const playingSeg = playback ? playbackAt(s, playbackTime).segment?.id : undefined;
  const box = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [flashId, setFlashId] = useState<string | null>(null);
  const notify = useStore((x) => x.notify);
  // „Diese Stelle prüfen“: Satz, der gerade zum Bearbeiten offen ist, und sein Entwurf
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  // Absatz, dessen Sprecher gerade korrigiert wird
  const [assigning, setAssigning] = useState<string | null>(null);

  async function setClip(segmentId: string, clip: boolean) {
    setAssigning(null);
    let quoted: string | null = null;
    if (clip) quoted = window.prompt("Wer ist im Einspieler zu hören? (leer lassen, wenn unklar)")?.trim() || null;
    const res = await fetch(`/api/sessions/${sid}/speakers`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "segment_kind", segmentId, kind: clip ? "clip" : "conversation", quoted }) });
    if (!res.ok) notify((await res.text().catch(() => "")) || "Ändern fehlgeschlagen.");
  }

  async function assignSpeaker(segmentId: string, speakerId: string | null) {
    setAssigning(null);
    const res = await fetch(`/api/sessions/${sid}/speakers`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "assign_segment", segmentId, speakerId }) });
    if (!res.ok) notify((await res.text().catch(() => "")) || "Zuordnung fehlgeschlagen.");
  }
  const canMark = s.session.source !== "demo";

  async function markForCheck() {
    if (!editing || sending) return;
    setSending(true);
    try {
      const res = await fetch(`/api/sessions/${sid}/claims`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ segmentId: editing.id, text: editing.text }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) notify(data.error ?? "Prüfung konnte nicht gestartet werden.");
      else notify(data.existing ? "Zu dieser Stelle gibt es schon eine Aussage." : "Wird geprüft – die Aussage erscheint im passenden Unterthema.");
      if (res.ok) setEditing(null);
    } finally {
      setSending(false);
    }
  }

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

  // Bei Ebenenwechsel: Aussage-Detail zeigt seine Stelle. Live folgen alle anderen Ebenen dem Gespräch,
  // sonst springt das Transkript zur ersten markierten Stelle.
  const scopeKey = scopeClaims.map((c) => c.id).join();
  useEffect(() => {
    if (activeSeg) (setFollow(false), scrollTo(activeSeg));
    else if (playback) setFollow(true);
    else if (scopeClaims[0] && !live) (setFollow(false), scrollTo(scopeClaims[0].segmentId));
    else (setFollow(true), toEnd());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, activeSeg, playback]);

  useEffect(() => {
    if (playback && follow && !activeSeg) scrollTo(playingSeg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback, playingSeg, follow, activeSeg]);

  // Wort für Wort: wächst der gerade gesprochene Absatz unten aus dem Bild, sanft nachscrollen
  const playingSegment = upToPlayer && playingSeg ? s.segments.find((x) => x.id === playingSeg) : undefined;
  const spokenLen = playingSegment ? spokenText(playingSegment, playbackTime).length : 0;
  useEffect(() => {
    const b = box.current;
    if (!b || !playingSeg || !follow || activeSeg) return;
    const el = b.querySelector<HTMLElement>(`[data-seg="${playingSeg}"]`);
    if (!el) return;
    const overflow = el.offsetTop + el.offsetHeight + 24 - (b.scrollTop + b.clientHeight);
    if (overflow <= 0) return;
    auto.current = Date.now();
    b.scrollTo({ top: b.scrollTop + overflow, behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spokenLen]);

  // Sprung per Zeitstempel
  useEffect(() => {
    if (!seek || !box.current?.getClientRects().length) return;
    const seg = [...s.segments].reverse().find((x) => x.start <= seek.t + 0.5) ?? s.segments[0];
    if (seg) {
      setFollow(playback);
      scrollTo(seg.id);
      setFlashId(seg.id);
      setTimeout(() => setFlashId(null), 1900);
      useStore.getState().consumeSeek(seek.n);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seek?.n]);

  // Live: am Ende bleiben, solange der Nutzer nicht hochscrollt
  const last = s.segments.at(-1)?.id;
  const [unseen, setUnseen] = useState(0);
  const previousLast = useRef(last);
  useEffect(() => {
    if (previousLast.current === last) return;
    previousLast.current = last;
    if (follow && !playback) toEnd(true);
    else if (last) setUnseen((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last]);
  const previousInterim = useRef(s.interim?.text);
  useEffect(() => {
    if (previousInterim.current === s.interim?.text) return;
    previousInterim.current = s.interim?.text;
    if (follow && !playback) toEnd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.interim?.text]);
  useEffect(() => {
    if (follow) setUnseen(0);
  }, [follow]);
  // Selbst gescrollt: unten = mitlaufen, weiter oben = Lesen, nicht stören
  const userAt = useRef(0);
  const hover = useRef(false);
  // Nur echtes Scrollen des Nutzers (Rad, Touch, Tasten, Scrollbalken) beendet das Mitlaufen. Scroll-Ereignisse
  // aus dem eigenen sanften Scrollen oder aus wachsendem Text (Wort für Wort) ließen es sonst hängen bleiben.
  const input = useRef(0);
  const onInput = () => (input.current = Date.now());
  const onScroll = () => {
    const b = box.current;
    if (!b || Date.now() - input.current > 1000) return;
    userAt.current = Date.now();
    // Beim Abspielen ist der gehörte Absatz der letzte: wer wieder ganz nach unten scrollt, läuft wieder mit
    setFollow((!playback || upToPlayer) && b.scrollHeight - b.scrollTop - b.clientHeight < 60);
  };
  const resume = () => {
    setFollow(true);
    if (playback) scrollTo(playingSeg);
    else toEnd(true);
  };
  // Esc: zurück ins Mitlaufen (die Ebene darüber öffnet SessionShell)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target instanceof HTMLInputElement)) resume();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback, playingSeg]);
  // Live und nicht im Aussage-Detail: nach 10 s ohne Scrollen (und Maus nicht über dem Transkript) wieder mitlaufen
  useEffect(() => {
    if (follow || !live || activeSeg) return;
    const t = setInterval(() => {
      if (!hover.current && Date.now() - userAt.current > 10_000 && Date.now() - auto.current > 10_000) resume();
    }, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow, live, activeSeg]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div>
          <div className="text-[13px] font-semibold">Transkript</div>
          <div className="text-[11px] text-ink-3">
            {scopeClaims.length ? `${scopeClaims.length} Stelle${scopeClaims.length === 1 ? "" : "n"} markiert` : `${segments.length} Abschnitte`}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={resume}
            className="rounded-md p-1.5 text-ink-3 hover:bg-surface-2 hover:text-ink"
            title={playback ? "Zur gehörten Stelle springen" : "Zum Ende springen"}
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
        className="relative flex-1 space-y-0.5 overflow-y-auto px-2 pt-2 pb-6 scrollbar-thin"
        onScroll={onScroll}
        onWheel={onInput}
        onTouchMove={onInput}
        onKeyDown={onInput}
        onPointerDown={onInput}
        onMouseEnter={() => (hover.current = true)}
        onMouseLeave={() => (hover.current = false)}
      >
        {syncPick && (
          <div className="sticky top-0 z-10 mb-1 flex items-center justify-between gap-2 rounded-lg bg-ink px-3 py-2 text-xs text-bg shadow">
            <span>Klicke auf den Absatz, der gerade zu hören ist.</span>
            <button type="button" onClick={() => useStore.getState().setSyncPick(false)} className="font-semibold underline">Abbrechen</button>
          </div>
        )}
        {segments.map((x, i) => {
          const c = claimBySeg.get(x.id);
          // Fortsetzung derselben Person kurz danach: ohne eigene Kopfzeile, wie ein Absatz im selben Beitrag
          const before = segments[i - 1];
          const cont = !!before && before.speakerId === x.speakerId && (before.kind ?? "conversation") === (x.kind ?? "conversation") && before.quoted === x.quoted && x.start - before.end < 5 && x.id !== playingSeg && assigning !== x.id;
          const hl = inScope.has(x.id);
          const sp = s.speakers.find((y) => y.id === x.speakerId);
          const dimmed = scopeClaims.length > 0 && !hl;
          return (
            <div
              key={x.id}
              data-seg={x.id}
              aria-current={x.id === playingSeg ? "time" : undefined}
              onClick={() => {
                if (syncPick) {
                  // Abgleich: Dieser Absatz ist gerade zu hören. Playerzeit = Transkriptzeit + Versatz
                  const player = playbackTime + (s.session.audioOffset ?? 0);
                  useStore.getState().setSyncPick(false);
                  void saveAudioOffset(sid, player - x.start);
                  notify("Transkript und Player sind abgeglichen.");
                  return;
                }
                if (c) go(paths.claim(sid, c.id), "jump");
              }}
              className={`group relative rounded-lg px-3 ${cont ? "pt-0 pb-1.5" : "pt-2 pb-1.5"} text-[13px] leading-relaxed transition ${c || syncPick ? "cursor-pointer hover:bg-surface-2" : ""} ${syncPick ? "hover:ring-1 hover:ring-accent" : ""} ${x.id === activeSeg || x.id === playingSeg ? "bg-accent/10" : hl ? "bg-surface-2/80" : ""} ${dimmed ? "opacity-55" : ""} ${flashId === x.id ? "flash" : ""} ${isFresh(fresh, x.id) ? "is-fresh" : ""}`}
            >
              {c && <span className="absolute top-2.5 bottom-2.5 left-0.5 w-[3px] rounded-full" style={{ background: verdictColor(c.verdict) }} title="Enthält eine geprüfte Aussage" />}
              {!cont && <div className="mb-0.5 flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setAssigning(assigning === x.id ? null : x.id);
                  }}
                  className="rounded font-semibold hover:underline"
                  style={{ color: x.kind === "clip" ? "var(--ink-2)" : `var(--sp${(sp?.color ?? 0) % 4})` }}
                  title="Falsche Person? Hier für diesen Absatz ändern"
                  aria-expanded={assigning === x.id}
                >
                  {segmentSpeakerLabel(s, x)}
                </button>
                {x.manualSpeakerId && <span className="text-ink-3" title="Von dir für diesen Absatz zugeordnet">· von dir</span>}
                {(x.kind === "advertisement" || x.kind === "disclaimer") && (
                  <span className="rounded border border-line px-1.5 text-ink-2">{x.kind === "advertisement" ? "Werbung" : "Disclaimer"}</span>
                )}
                <span className="font-mono text-ink-3 tabular-nums">{fmtTime(x.start)}</span>
                {x.id === playingSeg && <span className="font-semibold text-accent">Gerade zu hören</span>}
              </div>}
              {assigning === x.id && (
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                  <span className="text-[11px] text-ink-3">Gesagt von:</span>
                  {s.speakers.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => void assignSpeaker(x.id, p.id)}
                      className={`rounded-full border px-2 py-0.5 text-[11px] ${p.id === x.speakerId ? "border-accent text-accent" : "border-line text-ink-2 hover:border-accent hover:text-accent"}`}
                    >
                      {p.name || p.label}
                    </button>
                  ))}
                  {(!x.kind || x.kind === "conversation" || x.kind === "clip") && (
                    <button
                      type="button"
                      onClick={() => void setClip(x.id, x.kind !== "clip")}
                      className={`rounded-full border px-2 py-0.5 text-[11px] ${x.kind === "clip" ? "border-accent text-accent" : "border-line text-ink-2 hover:border-accent hover:text-accent"}`}
                      title="Eingespielter O-Ton statt Gespräch"
                    >
                      Einspieler
                    </button>
                  )}
                  {x.manualSpeakerId && (
                    <button type="button" onClick={() => void assignSpeaker(x.id, null)} className="rounded-full px-2 py-0.5 text-[11px] text-ink-3 hover:text-ink">
                      Wie erkannt
                    </button>
                  )}
                </div>
              )}
              <div className={`${hl || !scopeClaims.length ? "text-ink" : "text-ink-2"} ${x.kind === "clip" ? "border-l-2 border-line pl-2 italic" : ""}`}>{upToPlayer ? spokenText(x, playbackTime) : x.text}</div>
              {editing?.id !== x.id && (cont || (canMark && !c && (!x.kind || x.kind === "conversation" || x.kind === "clip"))) && (
                <span className="absolute top-1 right-1.5 hidden items-center gap-1 rounded-full bg-surface/95 p-0.5 shadow-sm group-focus-within:inline-flex group-hover:inline-flex">
                  {cont && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setAssigning(x.id);
                      }}
                      className="rounded-full border border-line px-2 py-0.5 text-[11px] text-ink-3 hover:border-accent hover:text-accent"
                      title="Diesen Absatz einer anderen Person zuordnen"
                    >
                      Person
                    </button>
                  )}
                  {canMark && !c && (!x.kind || x.kind === "conversation" || x.kind === "clip") && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditing({ id: x.id, text: x.text });
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[11px] text-ink-3 hover:border-accent hover:text-accent"
                      title="Diese Aussage mit Websuche prüfen lassen"
                    >
                      <Search size={11} /> Prüfen
                    </button>
                  )}
                </span>
              )}
              {editing?.id === x.id && (
                <div className="mt-2 space-y-2" onClick={(e) => e.stopPropagation()}>
                  <textarea
                    value={editing.text}
                    onChange={(e) => setEditing({ id: x.id, text: e.target.value })}
                    rows={3}
                    aria-label="Zu prüfende Aussage"
                    className="w-full rounded-lg border border-line bg-bg px-2.5 py-2 text-[13px] outline-none focus:border-accent"
                  />
                  <p className="text-[11px] text-ink-3">Kürze oder präzisiere die Aussage, wenn nur ein Teil des Satzes geprüft werden soll.</p>
                  <div className="flex gap-2">
                    <button type="button" disabled={sending || !editing.text.trim()} onClick={() => void markForCheck()} className="rounded-full bg-ink px-3 py-1 text-[11px] font-medium text-bg disabled:opacity-40">
                      Prüfen
                    </button>
                    <button type="button" onClick={() => setEditing(null)} className="rounded-full px-3 py-1 text-[11px] text-ink-3 hover:text-ink">
                      Abbrechen
                    </button>
                  </div>
                </div>
              )}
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
        {!follow && (live || playback) && (
          <button
            onClick={resume}
            className="sticky bottom-2 z-10 ml-auto mr-1 flex w-fit items-center gap-1.5 rounded-full bg-ink px-3 py-1.5 text-[11px] font-semibold text-bg shadow-lg"
          >
            <span className="size-1.5 animate-pulse rounded-full bg-bad" /> {playback ? "Zur gehörten Stelle" : `Live${unseen > 0 ? ` · ${unseen} neu` : ""}`} ↓
          </button>
        )}
      </div>
    </div>
  );
}
