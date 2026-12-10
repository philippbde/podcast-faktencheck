"use client";
import { ArrowLeft, BookOpen, ScrollText, LayoutGrid, Loader2, MoreHorizontal, Radio, PanelRightClose, PanelRightOpen, RotateCcw, Sparkles, Text } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Op, Snapshot } from "@/lib/types";
import { effectiveView, useStore, type View } from "@/lib/store";
import { singleTopic } from "@/lib/tree";
import { connectSessionEvents } from "@/lib/session-events";
import { paths, resolvePath, resolvePendingTransition, restoreScroll, siblingsOf, useGo, useLevel, type Level } from "@/lib/nav";
import { Breadcrumb, CommandPalette, FilterBar, Notices, PaletteHint } from "./Chrome";
import { TranscriptPanel } from "./TranscriptPanel";
import { SessionRuntime } from "./Runtime";
import { ActivityButton, Overlays } from "./Overlays";
import { NerdStats } from "./NerdStats";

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
    if (op.type === "session_meta" && op.patch.contextStatus === "done") notify("Kontext zur Folge ist recherchiert – fließt ab jetzt in Gliederung und Prüfung ein.");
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
        if (op.reasoning.includes("⚠ Die erneute Prüfung ist fehlgeschlagen")) notify("Die erneute Prüfung ist fehlgeschlagen – der letzte Befund bleibt stehen.");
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
      if (paletteOpen || mobileSheet || useStore.getState().overlay || t.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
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

  return (
    <div className="min-h-screen">
      <NerdStats s={snap} />
      <div ref={hdr} className="vt-chrome sticky top-0 z-30 border-b border-line bg-bg/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1600px] items-center gap-3 px-4 py-2.5 sm:px-6">
          <a href="/" className="flex items-center gap-2 rounded-lg py-1 pr-2 text-[13px] font-semibold" title="Alle Folgen">
            <span className="grid size-7 place-items-center rounded-lg bg-ink text-bg">
              <Sparkles size={14} />
            </span>
            <span className="hidden sm:inline">Faktencheck</span>
          </a>
          <div className="h-5 w-px bg-line" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium">{snap.session.title}</div>
            <div className="flex items-center gap-1.5 text-[11px] text-ink-3">
              <span className={`size-1.5 rounded-full ${connected ? "bg-ok" : "bg-bad"}`} />
              {isDemo
                ? "Demo-Daten · Urteile von Hand angelegt, nicht live geprüft"
                : { running: snap.session.source === "live" ? "Live" : "Wird verarbeitet", done: "Abgeschlossen", error: "Abgebrochen", idle: "Bereit" }[snap.session.status]}
            </div>
          </div>
          <ViewToggle s={snap} />
          {!isDemo && <ContextButton s={snap} />}
          <ActivityButton />
          <PaletteHint />
          {isDemo && (
            <>
              <button
                onClick={async () => {
                  await fetch(`/api/sessions/${sessionId}/simulate`, { method: "POST" });
                  notify("Live-Simulation läuft: In den nächsten 11 Sekunden kommen neue Aussagen, Prüfungen und Umbauten.");
                }}
                className="hidden items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-2 hover:border-accent hover:text-accent md:flex"
                title="Spielt Live-Ereignisse ab (neue Aussage, Prüfergebnis, Umbenennung, Zusammenlegung)"
              >
                <Sparkles size={13} /> Live simulieren
              </button>
              <button
                onClick={async () => {
                  await fetch(`/api/sessions/${sessionId}/reset`, { method: "POST" });
                  window.location.href = paths.session(sessionId);
                }}
                className="hidden rounded-full p-2 text-ink-3 hover:bg-surface-2 hover:text-ink md:block"
                title="Demo zurücksetzen"
              >
                <RotateCcw size={14} />
              </button>
            </>
          )}
          <ExportMenu id={sessionId} canDelete={!isDemo} />
          <button
            onClick={() => toggleTranscript()}
            className="hidden rounded-full p-2 text-ink-3 hover:bg-surface-2 hover:text-ink lg:block"
            title="Transkript ein-/ausblenden (T)"
          >
            {transcriptOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
          </button>
        </div>
        <div className="mx-auto flex max-w-[1600px] flex-col gap-2 px-4 pb-2.5 sm:px-6 2xl:flex-row 2xl:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            {up && (
              <button onClick={() => go(up, "out")} className="rounded-md p-1 text-ink-3 hover:bg-surface-2 hover:text-ink" title="Eine Ebene hoch (Esc)">
                <ArrowLeft size={16} />
              </button>
            )}
            <Breadcrumb s={snap} />
          </div>
          {!(level.kind === "session" && effectiveView(snap, view) === "overview") && <FilterBar s={snap} />}
        </div>
        <SessionRuntime s={snap} />
      </div>

      <div className="mx-auto flex max-w-[1600px] gap-6 px-4 sm:px-6">
        <main className="min-w-0 flex-1 py-6 pb-28 lg:pb-10" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
          {children}
          <KeyHints level={level.kind} />
        </main>
        {transcriptOpen && (
          <aside className="vt-transcript sticky top-[calc(var(--hdr,110px)+24px)] my-6 hidden h-[calc(var(--vh,100dvh)-var(--hdr,110px)-48px)] w-[min(400px,32vw)] shrink-0 self-start overflow-hidden rounded-2xl border border-line bg-surface lg:block">
            <TranscriptPanel s={snap} />
          </aside>
        )}
      </div>

      {/* Mobil: Transkript als Bottom-Sheet */}
      <button
        onClick={() => setMobileSheet(true)}
        className="fixed right-4 bottom-4 z-30 flex items-center gap-2 rounded-full bg-ink px-4 py-2.5 text-[13px] font-medium text-bg shadow-xl lg:hidden"
      >
        <Text size={15} /> Transkript
      </button>
      {mobileSheet && (
        <div className="fixed inset-0 z-40 bg-black/30 lg:hidden" onClick={() => setMobileSheet(false)}>
          <div className="absolute inset-x-0 bottom-0 flex h-[70vh] flex-col overflow-hidden rounded-t-2xl border-t border-line bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line" />
            <TranscriptPanel s={snap} onClose={() => setMobileSheet(false)} />
          </div>
        </div>
      )}

      <CommandPalette s={snap} />
      <Notices />
    </div>
  );
}

function ExportMenu({ id, canDelete }: { id: string; canDelete: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const paletteOpen = useStore((x) => x.paletteOpen);
  const overlay = useStore((x) => x.overlay);
  useEffect(() => { if (paletteOpen || overlay) setOpen(false); }, [paletteOpen, overlay]);
  useEffect(() => {
    if (!open || paletteOpen || overlay) return;
    const outside = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      setOpen(false);
      ref.current?.querySelector("button")?.focus();
    };
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open, paletteOpen, overlay]);
  return (
    <div ref={ref} className="relative">
      <button aria-expanded={open} onClick={() => setOpen(!open)} className="rounded-full p-2 text-ink-3 hover:bg-surface-2 hover:text-ink" title="Exportieren und mehr">
        <MoreHorizontal size={16} />
      </button>
      {open && (
        <div className="absolute top-full right-0 z-40 w-60 rounded-xl border border-line bg-surface p-1 text-[13px] shadow-xl">
          <a className="block rounded-lg px-3 py-2 hover:bg-surface-2" href={`/api/sessions/${id}/export?format=md`}>
            Export als Markdown
          </a>
          <a className="block rounded-lg px-3 py-2 hover:bg-surface-2" href={`/api/sessions/${id}/export?format=md&only=problems`} title="Nur falsche, irreführende, teilweise richtige und unbelegte Aussagen">
            Nur Problematisches (Markdown)
          </a>
          <a className="block rounded-lg px-3 py-2 hover:bg-surface-2" href={`/api/sessions/${id}/export?format=json`}>
            Export als JSON
          </a>
          {canDelete && (
            <button
              className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left hover:bg-surface-2"
              onClick={() => {
                setOpen(false);
                useStore.getState().toggleNerds();
              }}
            >
              Statistiken für Nerds <kbd className="rounded border border-line px-1.5 font-mono text-[10px] text-ink-3">N</kbd>
            </button>
          )}
          {canDelete && (
            <button
              className="block w-full rounded-lg px-3 py-2 text-left text-bad hover:bg-surface-2"
              onClick={async () => {
                if (!confirm("Diese Folge mit allen Aussagen und Prüfungen löschen? Das lässt sich nicht rückgängig machen.")) return;
                await fetch(`/api/sessions/${id}`, { method: "DELETE" });
                window.location.href = "/";
              }}
            >
              Folge löschen
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function KeyHints({ level }: { level: Level["kind"] }) {
  const k = "rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-2";
  return (
    <div className="mt-10 hidden flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-ink-3 md:flex">
      {level === "session" ? (
        <span><kbd className={k}>←</kbd> <kbd className={k}>→</kbd> Kachel wählen · <kbd className={k}>↵</kbd> öffnen</span>
      ) : (
        <>
          <span><kbd className={k}>←</kbd> <kbd className={k}>→</kbd> vorheriges / nächstes</span>
          <span><kbd className={k}>Esc</kbd> eine Ebene hoch</span>
        </>
      )}
      <span><kbd className={k}>⌘K</kbd> springen</span>
      <span><kbd className={k}>T</kbd> Transkript</span>
    </div>
  );
}

/** Umschalter zwischen Live-Ansicht (aktuelles Thema + Ticker) und Stöbern (nur die Themen-Kacheln). */
function ViewToggle({ s }: { s: Snapshot }) {
  const view = useStore((x) => x.view);
  const setView = useStore((x) => x.setView);
  const level = useLevel();
  const go = useGo();
  const cur = effectiveView(s, view);
  const pick = (v: View) => {
    setView(v);
    if (v === "live" && s.session.source === "episode") useStore.getState().toggleTranscript(true);
    if (level.kind !== "session") go(paths.session(s.session.id), "out");
    else window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const running = s.session.status === "running";
  return (
    <div className="flex items-center rounded-full border border-line bg-surface p-0.5 text-xs font-medium" role="radiogroup" aria-label="Ansicht">
      {(
        [
          ["overview", "Übersicht", <ScrollText key="o" size={13} />],
          ["live", "Live", <Radio key="r" size={13} />],
          ["browse", "Stöbern", <LayoutGrid key="g" size={13} />],
        ] as const
      ).map(([v, label, icon]) => (
        <button
          key={v}
          role="radio"
          aria-checked={cur === v}
          aria-label={label}
          onClick={() => pick(v)}
          className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 transition ${cur === v ? "bg-ink text-bg" : "text-ink-2 hover:text-ink"}`}
          title={v === "overview" ? "Zusammenfassung, Erkenntnisse und Prüfergebnisse der ganzen Folge" : v === "live" ? s.session.source === "episode" ? "Transkript und Aussagen folgen der Wiedergabeposition" : "Aktuelles Thema und Live-Ticker oben auf der Folgenseite" : "Nur die Themen zum Durchstöbern"}
        >
          {v === "live" && running && cur !== "live" ? <span className="size-1.5 animate-pulse rounded-full bg-bad" /> : icon}
          <span className="hidden sm:inline">{label}</span>
        </button>
      ))}
    </div>
  );
}

/** Kopfleisten-Knopf für den Rechercheauftrag; zeigt, ob ein Dossier da ist oder gerade recherchiert wird. */
function ContextButton({ s }: { s: Snapshot }) {
  const setOverlay = useStore((x) => x.setOverlay);
  const st = s.session.contextStatus;
  const has = !!s.session.contextDossier || !!s.session.contextNotes;
  return (
    <div className="relative">
    <button
      onClick={() => setOverlay("context")}
      className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs ${has ? "border-accent/40 text-accent" : "border-line text-ink-3"} bg-surface hover:border-ink-3 hover:text-ink`}
      title={st === "running" ? "Recherchiere Kontext zur Folge …" : has ? "Kontext zur Folge ansehen/ändern" : "Kontext zur Folge hinzufügen (Webseite, Shownotes, Notizen)"}
    >
      {st === "running" ? <Loader2 size={14} className="animate-spin" /> : <BookOpen size={14} />}
      <span className="hidden xl:inline">{st === "running" ? "Recherchiere …" : has ? "Kontext" : "Kontext hinzufügen"}</span>
    </button>
    <Overlays id="context" />
    </div>
  );
}
