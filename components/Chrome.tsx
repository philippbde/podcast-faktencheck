"use client";
import { Overlays } from "./Overlays";
import { Check, ChevronDown, ChevronRight, RefreshCw, Pencil, Search, SlidersHorizontal, X } from "lucide-react";
import { Menu } from "./ui/Menu";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Snapshot } from "@/lib/types";
import { singleTopic, aspectsOf, claimsOfAspect, claimsOfTopic, findingOf, speakerName, stats, topicsSorted, type FilterMode } from "@/lib/tree";
import { useStore } from "@/lib/store";
import { paths, resolvePath, useGo, useLevel } from "@/lib/nav";
import { Link } from "./Levels";
import { VerdictDot, StatCounts } from "./Verdict";

// ---------------------------------------------------------------------------
// Breadcrumb mit Geschwister-Dropdown

interface Crumb {
  label: string;
  href: string;
  siblings?: { id: string; label: string; href: string; dot?: React.ReactNode; extra?: React.ReactNode }[];
  currentId?: string;
}

export function Breadcrumb({ s }: { s: Snapshot }) {
  const sid = useParams<{ id: string }>().id;
  const level = useLevel();
  const mergedInto = useStore((x) => x.mergedInto);
  const { topic, aspect, claim } = resolvePath(s, level, mergedInto);

  const crumbs: Crumb[] = [{ label: "Folge", href: paths.session(sid) }];
  if (topic && !singleTopic(s))
    crumbs.push({
      label: topic.title,
      href: paths.topic(sid, topic.id),
      currentId: topic.id,
      siblings: topicsSorted(s).map((t) => ({
        id: t.id,
        label: t.title,
        href: paths.topic(sid, t.id),
        extra: <StatCounts st={stats(claimsOfTopic(s, t.id).map((c) => c.verdict))} />,
      })),
    });
  if (aspect && topic)
    crumbs.push({
      label: aspect.title,
      href: paths.aspect(sid, aspect.id),
      currentId: aspect.id,
      siblings: aspectsOf(s, topic.id).map((a) => ({
        id: a.id,
        label: a.title,
        href: paths.aspect(sid, a.id),
        extra: <StatCounts st={stats(claimsOfAspect(s, a.id).map((c) => c.verdict))} />,
      })),
    });
  if (claim && aspect)
    crumbs.push({
      label: claim.text,
      href: paths.claim(sid, claim.id),
      currentId: claim.id,
      siblings: claimsOfAspect(s, aspect.id).map((c) => ({ id: c.id, label: findingOf(c) || c.text, href: paths.claim(sid, c.id), dot: <VerdictDot v={c.verdict} /> })),
    });

  return (
    <nav aria-label="Pfad" className="flex min-w-0 items-center gap-0.5 text-[13px]">
      {crumbs.map((c, i) => (
        <span key={i} className={`flex items-center gap-0.5 ${i === 0 ? "shrink-0" : "min-w-[4.5rem]"} ${i === crumbs.length - 1 ? "min-w-0 shrink" : "shrink-[3]"}`}>
          {i > 0 && <ChevronRight size={14} className="shrink-0 text-ink-3" />}
          <CrumbItem c={c} last={i === crumbs.length - 1} depth={crumbs.length - 1 - i} />
        </span>
      ))}
    </nav>
  );
}

function CrumbItem({ c, last, depth }: { c: Crumb; last: boolean; depth: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), setOpen(false));
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  const hover = (v: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(v), v ? 250 : 200);
  };
  return (
    <span
      ref={ref}
      className="relative flex min-w-0 items-center"
      onMouseEnter={() => c.siblings && window.matchMedia("(hover: hover)").matches && hover(true)}
      onMouseLeave={() => c.siblings && hover(false)}
    >
      <Link
        href={c.href}
        dir={last ? "jump" : "out"}
        className={`truncate rounded-md px-1.5 py-1 ${last ? "font-semibold text-ink" : "text-ink-2 hover:bg-fill hover:text-ink"} ${depth > 1 ? "max-w-[9rem]" : last ? "max-w-[18rem]" : "max-w-[14rem]"}`}
        title={c.label}
      >
        {c.label}
      </Link>
      {c.siblings && (
        <button
          type="button"
          aria-label="Geschwister anzeigen"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="rounded-md p-0.5 text-ink-3 hover:bg-fill hover:text-ink"
        >
          <ChevronDown size={14} />
        </button>
      )}
      {open && c.siblings && (
        <div className="menu absolute top-full left-0 z-40 mt-1 max-h-[60vh] w-80 overflow-auto scrollbar-thin">
          {c.siblings.map((x) => (
            <Link
              key={x.id}
              href={x.href}
              dir="jump"
              onClickCapture={() => setOpen(false)}
              className={`menu-item ${x.id === c.currentId ? "bg-fill font-semibold" : ""}`}
            >
              {x.dot}
              <span className="line-clamp-2 flex-1">{x.label}</span>
              {x.extra}
            </Link>
          ))}
        </div>
      )}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Filter: Ansicht (Alle/Problematisch/Offen) als Segmented Control, alles Weitere im Filter-Menü

export function FilterBar({ s }: { s: Snapshot }) {
  const { filter, setFilter, sort, setSort } = useStore();
  const modes: [FilterMode, string][] = [
    ["all", "Alle"],
    ["problems", "Problematisch"],
    ["open", "Offen"],
  ];
  const st = stats(s.claims.map((c) => c.verdict));
  const count = { all: st.total, problems: st.bad + st.warn + st.unsup, open: st.open };
  const speaker = filter.speakerId ? s.speakers.find((x) => x.id === filter.speakerId) : null;
  const tuned = filter.mode !== "all" || !!filter.speakerId || sort !== "time";
  const modeSeg = (cls = "") => (
    <div className={`seg ${cls}`} role="radiogroup" aria-label="Filter">
      {modes.map(([m, label]) => (
        <button key={m} role="radio" aria-checked={filter.mode === m} onClick={() => setFilter({ mode: m })} title={`${count[m]} Aussagen`}>
          {label}
          {m !== "all" && count[m] > 0 && <span className="text-ink-3 tabular-nums">{count[m]}</span>}
        </button>
      ))}
    </div>
  );
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {modeSeg("hidden 2xl:inline-flex")}
      {speaker && (
        <button
          onClick={() => setFilter({ speakerId: null })}
          className="btn btn-sm max-w-[9rem] shrink-0"
          style={{ color: `var(--sp${speaker.color % 4})` }}
          title="Sprecherfilter aufheben"
        >
          <span className="truncate">{speakerName(s, speaker.id)}</span> <X size={11} className="shrink-0 text-ink-3" />
        </button>
      )}
      <Menu
        width="w-72"
        trigger={({ open, toggle }) => (
          <button onClick={toggle} aria-expanded={open} className={`tool relative ${tuned ? "text-accent" : ""}`} title="Filter, Sprecher und Sortierung" aria-label="Filter, Sprecher und Sortierung">
            <SlidersHorizontal size={16} strokeWidth={1.75} />
            {tuned && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-accent" />}
          </button>
        )}
        extra={<Overlays id="speakers" />}
      >
        {(close) => (
          <>
            <div className="menu-label">Anzeigen</div>
            <div className="px-2 pb-2">{modeSeg("w-full [&>button]:flex-1")}</div>
            <div className="menu-label">Sortieren</div>
            <div className="px-2 pb-2">
              <div className="seg w-full [&>button]:flex-1" role="radiogroup" aria-label="Sortieren">
                <button role="radio" aria-checked={sort === "time"} onClick={() => setSort("time")}>Nach Zeit</button>
                <button role="radio" aria-checked={sort === "critical"} onClick={() => setSort("critical")}>Kritischste zuerst</button>
              </div>
            </div>
            <div className="menu-sep" />
            <div className="menu-label">Stimme</div>
            <div role="radiogroup" aria-label="Sprecher" className="scrollbar-thin max-h-56 overflow-y-auto">
              <button role="radio" aria-checked={!filter.speakerId} onClick={() => setFilter({ speakerId: null })} className="menu-item">
                <Check size={13} className={filter.speakerId ? "invisible" : "text-accent"} /> Alle Stimmen
              </button>
              {s.speakers.map((sp) => (
                <button
                  key={sp.id}
                  role="radio"
                  aria-checked={filter.speakerId === sp.id}
                  onClick={() => setFilter({ speakerId: filter.speakerId === sp.id ? null : sp.id })}
                  className="menu-item"
                  title={speakerName(s, sp.id)}
                >
                  <Check size={13} className={filter.speakerId === sp.id ? "text-accent" : "invisible"} />
                  <span className="size-2 shrink-0 rounded-full" style={{ background: `var(--sp${sp.color % 4})` }} />
                  <span className="truncate">{speakerName(s, sp.id)}</span>
                </button>
              ))}
            </div>
            <div className="menu-sep" />
            <button className="menu-item" onClick={() => (close(), useStore.getState().setOverlay("speakers"))}>
              <Pencil size={13} className="text-ink-3" /> Sprecher benennen oder zusammenlegen …
            </button>
            <ReassignSpeakersButton s={s} />
          </>
        )}
      </Menu>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ⌘K – Sprungleiste

interface Hit {
  id: string;
  kind: "Thema" | "Unterthema" | "Aussage";
  label: string;
  sub: string;
  href: string;
  dot?: React.ReactNode;
}

export function CommandPalette({ s }: { s: Snapshot }) {
  const sid = useParams<{ id: string }>().id;
  const { paletteOpen, setPalette } = useStore();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const go = useGo();
  const inputRef = useRef<HTMLInputElement>(null);

  const all = useMemo<Hit[]>(() => {
    const topicTitle = (id: string) => s.topics.find((t) => t.id === id)?.title ?? "";
    return [
      ...s.topics.map((t) => ({ id: t.id, kind: "Thema" as const, label: t.title, sub: t.summary, href: paths.topic(sid, t.id) })),
      ...s.aspects.map((a) => ({ id: a.id, kind: "Unterthema" as const, label: a.title, sub: topicTitle(a.topicId), href: paths.aspect(sid, a.id) })),
      ...s.claims.map((c) => ({
        id: c.id,
        kind: "Aussage" as const,
        label: c.text,
        sub: s.aspects.find((a) => a.id === c.aspectId)?.title ?? "",
        href: paths.claim(sid, c.id),
        dot: <VerdictDot v={c.verdict} />,
      })),
    ];
  }, [s, sid]);

  const hits = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return all.filter((h) => h.kind !== "Aussage").slice(0, 30);
    return all.filter((h) => terms.every((t) => `${h.label} ${h.sub}`.toLowerCase().includes(t))).slice(0, 40);
  }, [q, all]);

  useEffect(() => {
    if (paletteOpen) {
      setQ("");
      setSel(0);
      inputRef.current?.focus();
    }
  }, [paletteOpen]);
  useEffect(() => setSel(0), [q]);

  if (!paletteOpen) return null;
  const choose = (h: Hit) => {
    setPalette(false);
    go(h.href, "jump");
  };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/20 px-4 pt-[12vh]" onMouseDown={() => setPalette(false)}>
      <div className="popover w-full max-w-xl overflow-hidden" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-line px-4">
          <Search size={16} className="text-ink-3" />
          <input
            ref={inputRef}
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (e.preventDefault(), setSel((x) => Math.min(x + 1, hits.length - 1)));
              if (e.key === "ArrowUp") (e.preventDefault(), setSel((x) => Math.max(x - 1, 0)));
              if (e.key === "Enter" && hits[sel]) choose(hits[sel]);
              if (e.key === "Escape") setPalette(false);
            }}
            placeholder="Thema, Unterthema oder Aussage suchen …"
            className="h-12 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-ink-3"
          />
          <kbd className="kbd kbd-sm">Esc</kbd>
        </div>
        <ul className="max-h-[50vh] overflow-auto p-1 scrollbar-thin">
          {hits.map((h, i) => (
            <li key={h.id}>
              <button
                onMouseEnter={() => setSel(i)}
                onClick={() => choose(h)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${i === sel ? "bg-fill" : ""}`}
              >
                <span className="w-20 shrink-0 text-[11px] text-ink-3">{h.kind}</span>
                {h.dot}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{h.label}</span>
                  <span className="block truncate text-xs text-ink-3">{h.sub}</span>
                </span>
              </button>
            </li>
          ))}
          {hits.length === 0 && <li className="p-6 text-center text-sm text-ink-3">Nichts gefunden.</li>}
        </ul>
      </div>
    </div>
  );
}

export function PaletteHint() {
  const setPalette = useStore((x) => x.setPalette);
  return (
    <button onClick={() => setPalette(true)} aria-label="Suchen" title="Thema, Unterthema oder Aussage suchen (⌘K)" className="tool">
      <Search size={16} strokeWidth={1.75} />
    </button>
  );
}

// ---------------------------------------------------------------------------

export function Notices() {
  const { notices, dismiss } = useStore();
  return (
    <div className="pointer-events-none fixed bottom-4 left-1/2 z-50 flex w-[min(92vw,28rem)] -translate-x-1/2 flex-col gap-2" aria-live="polite">
      {notices.map((n) => (
        <button
          key={n.id}
          onClick={() => dismiss(n.id)}
          className="popover pointer-events-auto px-4 py-3 text-left text-[13px] text-ink"
        >
          {n.text}
        </button>
      ))}
    </div>
  );
}


function ReassignSpeakersButton({ s }: { s: Snapshot }) {
  const [busy, setBusy] = useState(false);
  const notify = useStore((x) => x.notify);
  return <button
    type="button"
    disabled={busy || !s.segments.length}
    title="Sprecher anhand des bisherigen Gesprächs neu zuordnen"
    aria-busy={busy}
    className="menu-item"
    onClick={async () => {
      setBusy(true);
      try {
        const response = await fetch(`/api/sessions/${s.session.id}/speakers`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "reassign" }),
        });
        if (!response.ok) throw new Error(await response.text());
        notify("Sprecherzuordnung geprüft. Zuordnungen lassen sich unter Sprecher bearbeiten lösen.");
      } catch (e) { notify(e instanceof Error ? e.message : "Zuordnung fehlgeschlagen."); }
      finally { setBusy(false); }
    }}
  ><RefreshCw size={13} className={`text-ink-3 ${busy ? "animate-spin" : ""}`} /> {busy ? "Sprecher werden neu zugeordnet …" : "Sprecher neu zuordnen"}</button>;
}
