"use client";
import { BookOpen, ChevronLeft, Sparkles, Loader2, MoreHorizontal, PanelRightClose, PanelRightOpen, RotateCcw, Text } from "lucide-react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Op, Snapshot } from "@/lib/types";
import { effectiveView, useStore, type View } from "@/lib/store";
import { followsPlayer, singleTopic } from "@/lib/tree";
import { connectSessionEvents } from "@/lib/session-events";
import { paths, resolvePath, resolvePendingTransition, restoreScroll, siblingsOf, useGo, useLevel, type Level } from "@/lib/nav";
import { Breadcrumb, CommandPalette, FilterBar, Notices, PaletteHint } from "./Chrome";
import { Menu } from "./ui/Menu";
import { TranscriptPanel } from "./TranscriptPanel";
import { LiveTransport, SessionNotices, SessionRuntime, SessionStatus } from "./Runtime";
import { CheckLevelPicker } from "./CheckLevel";
import { ActivityButton, Overlays } from "./Overlays";
import { NerdStats } from "./NerdStats";
import { ReviewRing } from "./RefreshRing";
import { reducedMotion } from "@/lib/appearance";
import { DETAIL_WHOLE_EVENT } from "@/lib/nav";

export function SessionShell({ sessionId, children }: { sessionId: string; children: React.ReactNode }) {
  const { snap, setSnapshot, apply, view, notify, transcriptOpen, toggleTranscript, setPalette, paletteOpen, mergedInto, setConnected, connected } = useStore();
  const go = useGo();
  const level = useLevel();
  const pathname = usePathname();
  const ctx = useRef<{ level: Level; snap: Snapshot | null }>({ level, snap });
  ctx.current = { level, snap };
  const [mobileSheet, setMobileSheet] = useState(false);
  const hdr = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = hdr.current;
    if (!el) return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty("--hdr", `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, [snap !== null]);

  // Tatsächlich sichtbare Fensterhöhe als --vh. Chrome-Leisten wie „… wird geteilt“ verkleinern das
  // Fenster nachträglich; 100vh rechnet dann nicht immer richtig. Deshalb messen und regelmäßig nachprüfen.
  useEffect(() => {
    let last = 0;
    const sync = () => {
      const h = Math.round(window.visualViewport?.height ?? window.innerHeight);
      if (h !== last) {
        last = h;
        document.documentElement.style.setProperty("--vh", `${h}px`);
      }
    };
    sync();
    window.addEventListener("resize", sync);
    window.visualViewport?.addEventListener("resize", sync);
    const t = setInterval(sync, 1500);
    return () => {
      window.removeEventListener("resize", sync);
      window.visualViewport?.removeEventListener("resize", sync);
      clearInterval(t);
    };
  }, []);

  // Zoom-Übergang abschließen, sobald die neue Seite steht
  useEffect(() => {
    restoreScroll(pathname);
    resolvePendingTransition();
  }, [pathname]);

  // Live-Verbindung
  useEffect(() => {
    return connectSessionEvents(sessionId, {
      snapshot: setSnapshot,
      op: (op) => {
        announce(op);
        apply(op);
      },
      connected: setConnected,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  /** Hinweise, wenn sich etwas ändert, das man gerade ansieht – ohne den Nutzer herauszureißen. */
  function announce(op: Op) {
    const { level, snap: s } = ctx.current;
    if (!s) return;
    if (op.type === "session_meta" && op.error) notify(op.error);
    if (op.type === "session_meta" && op.patch.throttle === "on") notify("Diese Folge hat 2 $ Claude-Kosten erreicht. Ab jetzt wird sparsamer geprüft – oben bei den Kosten kannst du das rückgängig machen.");
    if (op.type === "session_meta" && op.patch.contextStatus === "done") notify(op.patch.title ? `Folge erkannt: ${op.patch.title}. Der Kontext wird ab jetzt genutzt.` : "Kontext zur Folge ist recherchiert – fließt ab jetzt in Gliederung und Prüfung ein.");
    if (op.type === "session_meta" && op.patch.contextStatus === "needs_link") notify("Welche Folge hörst du? Bitte ergänze den Link unter „Kontext zur Folge“.");
    const p = resolvePath(s, level, useStore.getState().mergedInto);
    if (op.type === "rename" && (op.id === p.topic?.id || op.id === p.aspect?.id)) {
      notify(`${op.kind === "topic" ? "Thema" : "Unterthema"} umbenannt in „${op.title}“.`);
    }
    if (op.type === "merge_topics" && (op.from === p.topic?.id || op.into === p.topic?.id)) {
      const from = s.topics.find((t) => t.id === op.from)?.title;
      const into = s.topics.find((t) => t.id === op.into)?.title;
      notify(`Thema „${from}“ wurde mit „${into}“ zusammengelegt.`);
      if (level.kind === "topic" && level.id === op.from) go(paths.topic(sessionId, op.into), "jump", true);
    }
    if (op.type === "move_aspect" && op.aspectId === p.aspect?.id) {
      notify(`Dieses Unterthema gehört jetzt zum Thema „${s.topics.find((t) => t.id === op.topicId)?.title}“.`);
    }
    if (op.type === "set_check" && level.kind === "claim" && level.id === op.claimId) {
      // Nur melden, wenn eine laufende Prüfung endet – nicht beim Start („pending“) oder beim Zurücksetzen
      const wasPending = s.claims.find((c) => c.id === op.claimId)?.verdict === "pending";
      if (wasPending && op.verdict !== "pending") {
        if (op.reasoning.includes("⚠ Die erneute Prüfung ist fehlgeschlagen")) notify("Die erneute Prüfung ist fehlgeschlagen – das bisherige Prüfergebnis bleibt erhalten.");
        else if (op.verdict === "unchecked") notify("Die Prüfung dieser Aussage ist fehlgeschlagen.");
        else notify("Das Prüfergebnis für diese Aussage ist da.");
      }
    }
  }

  function upHref(): string | null {
    if (!snap) return null;
    const p = resolvePath(snap, level, mergedInto);
    if (level.kind === "claim") return useStore.getState().returnTo ?? (p.aspect ? paths.aspect(sessionId, p.aspect.id) : paths.session(sessionId));
    if (level.kind === "aspect" && p.topic && !singleTopic(snap)) return paths.topic(sessionId, p.topic.id);
    if (level.kind === "aspect" && p.topic) return paths.session(sessionId);
    if (level.kind === "topic") return paths.session(sessionId);
    return null;
  }

  function sibling(delta: 1 | -1) {
    if (!snap) return;
    const sib = siblingsOf(snap, level, mergedInto, useStore.getState().filter);
    if (!sib?.current) return;
    const id = sib.ids[sib.ids.indexOf(sib.current) + delta];
    if (!id) return;
    const href = sib.kind === "topic" ? paths.topic(sessionId, id) : sib.kind === "aspect" ? paths.aspect(sessionId, id) : paths.claim(sessionId, id);
    go(href, delta > 0 ? "next" : "prev");
  }

  // Tastatur
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(!useStore.getState().paletteOpen);
        return;
      }
      const t = e.target as HTMLElement;
      if (paletteOpen || mobileSheet || useStore.getState().overlay || t.closest("input, textarea, select, [contenteditable], [role=menu]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape" || e.key === "Backspace") {
        const up = upHref();
        if (up) (e.preventDefault(), go(up, "out"));
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        if (level.kind === "session") {
          const tiles = [...document.querySelectorAll<HTMLElement>("[data-tile]")];
          const i = tiles.indexOf(document.activeElement as HTMLElement);
          const n = tiles[Math.max(0, Math.min(tiles.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)))];
          n?.focus();
          e.preventDefault();
        } else {
          e.preventDefault();
          sibling(e.key === "ArrowRight" ? 1 : -1);
        }
      } else if (e.key === "/" ) {
        e.preventDefault();
        setPalette(true);
      } else if (e.key === "t") {
        toggleTranscript();
      } else if (e.key === "n") {
        useStore.getState().toggleNerds();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Wischen (Handy): links/rechts = Geschwister
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY });
  const onTouchEnd = (e: React.TouchEvent) => {
    if (!touch.current || level.kind === "session") return;
    const dx = e.changedTouches[0].clientX - touch.current.x;
    const dy = e.changedTouches[0].clientY - touch.current.y;
    touch.current = null;
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.8) sibling(dx < 0 ? 1 : -1);
  };

  // Mobil: Bei Zeitsprung Transkript-Sheet öffnen
  const seekN = useStore((x) => x.seek?.n);
  useEffect(() => {
    if (seekN && window.matchMedia("(max-width: 1023px)").matches) setMobileSheet(true);
  }, [seekN]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const sync = () => { if (desktop.matches) setMobileSheet(false); };
    sync();
    desktop.addEventListener("change", sync);
    return () => desktop.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!mobileSheet) return;
    const close = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || useStore.getState().overlay || useStore.getState().paletteOpen) return;
      e.stopImmediatePropagation();
      setMobileSheet(false);
    };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [mobileSheet]);

  if (!snap) {
    return (
      <div className="grid min-h-screen place-items-center text-sm text-ink-3">
        <div className="flex items-center gap-2">
          <span className="size-2 animate-pulse rounded-full bg-accent" /> Lade Folge …
        </div>
      </div>
    );
  }

  const isDemo = snap.session.source === "demo";
  const up = upHref();

  const showFilter = !(level.kind === "session" && effectiveView(snap, view) === "overview");

  return (
    <div className="min-h-screen">
      <NerdStats s={snap} />
      {/*
        Eine Werkzeugleiste auf denselben Kanten wie der Inhalt (px-4/sm:px-6): links Ort und Status,
        dann Ansicht, Mithören (Live) und Werkzeuge. Unter lg rutscht Mithören in eine eigene Zeile;
        Episoden haben darunter den Player.
      */}
      <div ref={hdr} className="vt-chrome toolbar sticky top-0 z-30">
        <div className="mx-auto flex min-h-[52px] max-w-[1600px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5 sm:px-6">
          <div className="flex min-w-0 flex-1 basis-0 items-center sm:basis-48 gap-1.5">
            <a href="/" className="tool -ml-1.5 shrink-0" title="Alle Folgen" aria-label="Alle Folgen">
              <Image src="/logo.svg" alt="" width={24} height={24} />
            </a>
            {level.kind === "session" ? (
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold" title={snap.session.title}>{snap.session.title}</div>
                <div className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-[11px] text-ink-3">
                  <span className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-ok" : "bg-bad"}`} title={connected ? "Verbunden" : "Verbindung unterbrochen"} />
                  <span className={snap.session.status === "error" ? "text-bad" : ""}>
                    {isDemo
                      ? "Demo · vorbereitete Analyse"
                      : { running: snap.session.source === "live" ? "Mithören" : "Wird verarbeitet", done: "Abgeschlossen", error: "Abgebrochen", idle: "Bereit" }[snap.session.status]}
                  </span>
                  {!isDemo && <ReviewRing sid={snap.session.id} active={snap.session.status === "running"} />}
                  {!isDemo && <SessionStatus s={snap} />}
                </div>
              </div>
            ) : (
              <div className="flex min-w-0 items-center gap-0.5">
                {up && (
                  <button onClick={() => go(up, "out")} className="tool shrink-0" title="Eine Ebene hoch (Esc)" aria-label="Eine Ebene hoch">
                    <ChevronLeft size={17} strokeWidth={1.75} />
                  </button>
                )}
                <Breadcrumb s={snap} />
              </div>
            )}
          </div>
          <ViewToggle s={snap} />
          {snap.session.source === "live" && (
            <div className="order-last flex basis-full items-center gap-1.5 lg:order-none lg:basis-auto">
              <span className="hidden h-5 w-px bg-line lg:block" aria-hidden />
              <LiveTransport s={snap} />
            </div>
          )}
          <div className="-mr-1.5 flex items-center gap-0.5">
            <span className="mr-1 hidden h-5 w-px bg-line sm:block" aria-hidden />
            {showFilter && <FilterBar s={snap} />}
            <PaletteHint />
            <ActivityButton />
            <button onClick={() => toggleTranscript()} className="tool hidden lg:inline-grid" title="Transkript ein-/ausblenden (T)" aria-label="Transkript ein-/ausblenden" aria-pressed={transcriptOpen}>
              {transcriptOpen ? <PanelRightClose size={17} strokeWidth={1.75} /> : <PanelRightOpen size={17} strokeWidth={1.75} />}
            </button>
            <MoreMenu s={snap} />
          </div>
        </div>
        <SessionRuntime s={snap} />
      </div>

      <div className="mx-auto flex max-w-[1600px] gap-6 px-4 sm:px-6">
        <main className="min-w-0 flex-1 pt-4 pb-28 lg:pb-10" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
          <div className="mb-4 space-y-2 empty:hidden">
            <SessionNotices s={snap} />
          </div>
          {children}
        </main>
        {transcriptOpen && (
          <aside className="vt-transcript sticky top-[calc(var(--hdr,110px)+16px)] mt-4 mb-6 hidden h-[calc(var(--vh,100dvh)-var(--hdr,110px)-32px)] w-(--transcript-w) shrink-0 self-start overflow-hidden rounded-[14px] border border-line bg-surface lg:block">
            <TranscriptPanel s={snap} />
          </aside>
        )}
      </div>

      {/* Mobil: Transkript als Bottom-Sheet */}
      <button
        onClick={() => setMobileSheet(true)}
        className="btn btn-lg fixed right-4 bottom-4 z-30 rounded-full shadow-[var(--shadow-pop)] lg:hidden"
      >
        <Text size={15} /> Transkript
      </button>
      {mobileSheet && (
        <div className="fixed inset-0 z-40 bg-black/25 lg:hidden" onClick={() => setMobileSheet(false)}>
          <div className="absolute inset-x-0 bottom-0 flex h-[70vh] flex-col overflow-hidden rounded-t-[14px] bg-surface shadow-[var(--shadow-pop)]" onClick={(e) => e.stopPropagation()}>
            <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line-strong" />
            <TranscriptPanel s={snap} onClose={() => setMobileSheet(false)} />
          </div>
        </div>
      )}

      <CommandPalette s={snap} />
      <Notices />
    </div>
  );
}

/** Menü „…“: Kontext, Export, Diagnose, Tastenkürzel, Zurücksetzen und Löschen – Zweitrangiges eine Ebene tiefer. */
function MoreMenu({ s }: { s: Snapshot }) {
  const id = s.session.id;
  const isDemo = s.session.source === "demo";
  const setOverlay = useStore((x) => x.setOverlay);
  const st = s.session.contextStatus;
  const hasContext = !!s.session.contextDossier || !!s.session.contextNotes;
  const item = "menu-item";
  const level = useLevel();
  const notify = useStore((x) => x.notify);
  return (
    <Menu
      width="w-80"
      trigger={({ open, toggle }) => (
        <button aria-expanded={open} onClick={toggle} className="tool relative" title="Kontext, Export und mehr" aria-label="Weitere Aktionen">
          <MoreHorizontal size={17} strokeWidth={1.75} />
          {st === "running" && <span className="absolute top-1 right-1 size-1.5 animate-pulse rounded-full bg-accent" title="Kontext wird recherchiert" />}
        </button>
      )}
      extra={<Overlays id="context" />}
    >
      {(close) => (
        <>
          {!isDemo && (
            <>
              <button className={item} onClick={() => (close(), setOverlay("context"))} title="Webseite, Shownotes und Notizen zur Folge">
                {st === "running" ? <Loader2 size={14} className="animate-spin text-ink-3" /> : <BookOpen size={14} className="text-ink-3" />}
                <span className="flex-1">Kontext zur Folge</span>
                <span className="text-[12px] text-ink-3">{st === "running" ? "Recherchiere …" : hasContext ? "Vorhanden" : "Hinzufügen"}</span>
              </button>
              {level.kind === "session" && s.claims.length > 0 && (
                <button
                  className={item}
                  title="Genauer gliedern, zusammenführen oder die Gliederung der ganzen Folge prüfen"
                  onClick={() => {
                    close();
                    window.scrollTo({ top: 0 });
                    window.dispatchEvent(new Event(DETAIL_WHOLE_EVENT));
                  }}
                >
                  <Sparkles size={14} className="text-ink-3" />
                  <span className="flex-1">Gliederung der Folge überarbeiten …</span>
                </button>
              )}
              <div className="menu-sep" />
              <div className="menu-label">Prüfumfang</div>
              <div className="px-2 pb-1.5 [&>.seg]:flex [&>.seg>button]:flex-1">
                <CheckLevelPicker compact onSaved={notify} throttledSessionId={s.session.throttle === "on" ? s.session.id : undefined} />
              </div>
              <div className="menu-sep" />
            </>
          )}
          <div className="menu-label">Exportieren</div>
          <a className={item} href={`/api/sessions/${id}/export?format=md`}>Als Markdown</a>
          <a className={item} href={`/api/sessions/${id}/export?format=md&only=problems`} title="Nur falsche, irreführende, teilweise richtige und unbelegte Aussagen">
            Nur Problematisches (Markdown)
          </a>
          <a className={item} href={`/api/sessions/${id}/export?format=json`}>Als JSON</a>
          <div className="menu-sep" />
          {!isDemo && (
            <button className={item} onClick={() => (close(), useStore.getState().toggleNerds())}>
              <span className="flex-1">Statistiken für Nerds</span> <kbd className="kbd kbd-sm">N</kbd>
            </button>
          )}
          <a className={item} href="/settings#tastatur">
            <span className="flex-1">Tastenkürzel</span>
          </a>
          {isDemo && (
            <button
              className={item}
              onClick={async () => {
                close();
                await fetch(`/api/sessions/${id}/reset`, { method: "POST" });
                window.location.href = paths.session(id);
              }}
            >
              <RotateCcw size={14} className="text-ink-3" /> Demo zurücksetzen
            </button>
          )}
          {!isDemo && (
            <>
              <div className="menu-sep" />
              <button
                className={`${item} text-bad`}
                onClick={async () => {
                  close();
                  if (!confirm("Diese Folge mit allen Aussagen und Prüfungen löschen? Das lässt sich nicht rückgängig machen.")) return;
                  await fetch(`/api/sessions/${id}`, { method: "DELETE" });
                  window.location.href = "/";
                }}
              >
                Folge löschen
              </button>
            </>
          )}
        </>
      )}
    </Menu>
  );
}

/** Ansichtswechsel zwischen Übersicht, Mitlesen und Gliederung. */
function ViewToggle({ s }: { s: Snapshot }) {
  const view = useStore((x) => x.view);
  const setView = useStore((x) => x.setView);
  const level = useLevel();
  const go = useGo();
  const cur = effectiveView(s, view);
  const pick = (v: View) => {
    setView(v);
    if (v === "live" && followsPlayer(s)) useStore.getState().toggleTranscript(true);
    if (level.kind !== "session") go(paths.session(s.session.id), "out");
    else window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
  };
  const running = s.session.status === "running";
  return (
    <div className="seg shrink-0 max-sm:order-last max-sm:w-full max-sm:[&>button]:flex-1" role="radiogroup" aria-label="Ansicht">
      {(
        [
          ["overview", "Übersicht"],
          ["live", "Mitlesen"],
          ["browse", "Gliederung"],
        ] as const
      ).map(([v, label]) => (
        <button
          key={v}
          role="radio"
          aria-checked={cur === v}
          aria-label={label}
          onClick={() => pick(v)}
          title={v === "overview" ? "Zusammenfassung, Erkenntnisse und Prüfergebnisse der ganzen Folge" : v === "live" ? followsPlayer(s) ? "Transkript und Aussagen folgen der Wiedergabeposition" : "Gesprächsstränge und Aussagen zur gehörten Stelle" : "Themen, Unterthemen und Aussagen"}
        >
          {v === "live" && running && cur !== "live" && <span className="size-1.5 animate-pulse rounded-full bg-bad" aria-hidden />}
          {label}
        </button>
      ))}
    </div>
  );
}
