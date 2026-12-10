"use client";
import { Overlays } from "./Overlays";
import { ChevronDown, ChevronRight, Command, Filter as FilterIcon, RefreshCw, Pencil, Search } from "lucide-react";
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
        className={`truncate rounded-md px-1.5 py-1 ${last ? "font-semibold text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"} ${depth > 1 ? "max-w-[9rem]" : last ? "max-w-[18rem]" : "max-w-[14rem]"}`}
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
          className="rounded-md p-0.5 text-ink-3 hover:bg-surface-2 hover:text-ink"
        >
          <ChevronDown size={14} />
        </button>
      )}
      {open && c.siblings && (
        <div className="absolute top-full left-0 z-40 mt-1 max-h-[60vh] w-80 overflow-auto rounded-xl border border-line bg-surface p-1 shadow-xl scrollbar-thin">
          {c.siblings.map((x) => (
            <Link
              key={x.id}
              href={x.href}
              dir="jump"
              onClickCapture={() => setOpen(false)}
              className={`flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] ${x.id === c.currentId ? "bg-surface-2 font-semibold" : "hover:bg-surface-2"}`}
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
// Filter- und Sortierleiste

export function FilterBar({ s }: { s: Snapshot }) {
  const { filter, setFilter, sort, setSort } = useStore();
  const modes: [FilterMode, string][] = [
    ["all", "Alle"],
    ["problems", "Problematisch"],
    ["open", "Offen"],
  ];
  const st = stats(s.claims.map((c) => c.verdict));
  const count = { all: st.total, problems: st.bad + st.warn + st.unsup, open: st.open };
  return (
    <div className="flex flex-wrap items-center gap-2 md:flex-nowrap">
      <FilterIcon size={14} className="shrink-0 text-ink-3" />
      <div className="flex h-7 shrink-0 items-center rounded-full border border-line bg-surface p-0.5" role="radiogroup" aria-label="Filter">
        {modes.map(([m, label]) => (
          <button
            key={m}
            role="radio"
            aria-checked={filter.mode === m}
            onClick={() => setFilter({ mode: m })}
            className={`h-full whitespace-nowrap rounded-full px-3 text-xs font-medium transition ${filter.mode === m ? "bg-ink text-bg" : "text-ink-2 hover:text-ink"}`}
          >
            {label} <span className="inline-block min-w-[2ch] text-left opacity-60 tabular-nums">{count[m]}</span>
          </button>
        ))}
      </div>
      {/* Viele Stimmen: die Namen scrollen in einer Zeile, statt die Filterzeile umzubrechen. */}
      <div className="flex h-7 min-w-0 max-w-full items-center rounded-full border border-line bg-surface p-0.5 sm:max-w-[40rem]">
      <div className="scrollbar-none flex min-w-0 flex-nowrap items-center overflow-x-auto" role="radiogroup" aria-label="Sprecher">
        <button
          role="radio"
          aria-checked={!filter.speakerId}
          onClick={() => setFilter({ speakerId: null })}
          className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium ${!filter.speakerId ? "bg-surface-2 text-ink" : "text-ink-2 hover:text-ink"}`}
        >
          Alle Stimmen
        </button>
        {s.speakers.map((sp) => (
          <button
            key={sp.id}
            role="radio"
            aria-checked={filter.speakerId === sp.id}
            onClick={() => setFilter({ speakerId: filter.speakerId === sp.id ? null : sp.id })}
            className={`max-w-[10rem] shrink-0 truncate rounded-full px-3 py-1 text-xs font-medium ${filter.speakerId === sp.id ? "bg-surface-2" : "hover:bg-surface-2/60"}`}
            style={{ color: `var(--sp${sp.color % 4})` }}
            title={speakerName(s, sp.id)}
          >
            {speakerName(s, sp.id)}
          </button>
        ))}
      </div>
        <ReassignSpeakersButton s={s} />
        <span className="relative shrink-0">
        <button
          onClick={() => useStore.getState().setOverlay("speakers")}
          className="rounded-full px-2 py-1 text-ink-3 hover:bg-surface-2 hover:text-ink"
          title="Sprecher benennen oder zusammenlegen"
          aria-label="Sprecher bearbeiten"
        >
          <Pencil size={12} />
        </button>
        <Overlays id="speakers" align="left" />
        </span>
      </div>
      <label className="ml-auto flex shrink-0 items-center text-xs text-ink-3" title="Sortieren">
        <span className="sr-only">Sortieren</span>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as "time" | "critical")}
          className="h-7 w-32 rounded-full xl:w-36 border border-line bg-surface px-2.5 text-xs font-medium text-ink-2"
        >
          <option value="time">Nach Zeit</option>
          <option value="critical">Kritischste zuerst</option>
        </select>
      </label>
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
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 px-4 pt-[12vh] backdrop-blur-[2px]" onMouseDown={() => setPalette(false)}>
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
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
          <kbd className="rounded border border-line px-1.5 py-0.5 text-[10px] text-ink-3">Esc</kbd>
        </div>
        <ul className="max-h-[50vh] overflow-auto p-1 scrollbar-thin">
          {hits.map((h, i) => (
            <li key={h.id}>
              <button
                onMouseEnter={() => setSel(i)}
                onClick={() => choose(h)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left ${i === sel ? "bg-surface-2" : ""}`}
              >
                <span className="w-20 shrink-0 text-[10px] font-semibold tracking-wide text-ink-3 uppercase">{h.kind}</span>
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
    <button
      onClick={() => setPalette(true)}
      aria-label="Suchen"
      className="flex shrink-0 items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-xs text-ink-3 hover:text-ink"
    >
      <Search size={13} /> <span className="hidden sm:inline">Suchen</span>
      <kbd className="hidden items-center rounded border border-line px-1 text-[10px] sm:inline-flex">
        <Command size={10} />K
      </kbd>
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
          className="pointer-events-auto rounded-xl bg-ink px-4 py-3 text-left text-[13px] text-bg shadow-xl"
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
    title={busy ? "Sprecher werden neu zugeordnet …" : "Sprecher anhand des bisherigen Gesprächs neu zuordnen"}
    aria-label="Sprecher neu zuordnen"
    aria-busy={busy}
    className="shrink-0 rounded-full px-2 py-1 text-ink-3 hover:bg-surface-2 hover:text-ink disabled:opacity-50"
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
  ><RefreshCw size={12} className={busy ? "animate-spin" : ""} /></button>;
}
