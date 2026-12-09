"use client";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, List, Play, Quote, RefreshCw, Search, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import type { Claim, Snapshot } from "@/lib/types";
import {
  aspectsOf,
  claimsOfAspect,
  claimsOfTopic,
  findingOf,
  firstStart,
  hasResult,
  fmtTime,
  matches,
  severity,
  speakerName,
  stats,
  statsSeverity,
  singleTopic,
  topicsSorted,
  VERDICT_LABEL,
} from "@/lib/tree";
import { effectiveView, isFresh, useStore } from "@/lib/store";
import { factSequence, paths, resolvePath, siblingsOf, useGo, useLevel, type Dir } from "@/lib/nav";
import { Relevance, StatCounts, VerdictBadge, VerdictBar, verdictColor } from "./Verdict";
import { requestCheck } from "./Runtime";
import { CheckLevelPicker } from "./CheckLevel";

function useSessionId() {
  return useParams<{ id: string }>().id;
}

function Link({ href, dir = "in", className, children, ...rest }: { href: string; dir?: Dir; className?: string; children: React.ReactNode } & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  const go = useGo();
  return (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        go(href, dir);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

export function SpeakerTag({ s, id }: { s: Snapshot; id: string }) {
  const sp = s.speakers.find((x) => x.id === id);
  return (
    <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: `var(--sp${(sp?.color ?? 0) % 4})` }}>
      <span className="size-1.5 rounded-full" style={{ background: "currentColor" }} />
      {speakerName(s, id)}
    </span>
  );
}

export function TimeButton({ t }: { t: number }) {
  const seekTo = useStore((s) => s.seekTo);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        seekTo(t);
      }}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] text-ink-2 tabular-nums hover:bg-surface-2 hover:text-ink"
      title="Zu dieser Stelle springen"
    >
      <Play size={10} fill="currentColor" />
      {fmtTime(t)}
    </button>
  );
}

// ---------------------------------------------------------------------------

function Tile({
  id,
  href,
  title,
  summary,
  meta,
  claims,
  aspectName,
}: {
  id: string;
  href: string;
  title: string;
  summary: string;
  meta: string;
  claims: Claim[];
  /** Auf Folgen-Ebene: zeigt bei Treffern den Aspekt dazu an */
  aspectName?: (aspectId: string) => string;
}) {
  const sid = useSessionId();
  const fresh = useStore((s) => s.fresh);
  const filter = useStore((s) => s.filter);
  const active = filter.mode !== "all" || !!filter.speakerId;
  const hits = active ? claims.filter((c) => matches(c, filter)).sort((a, b) => severity(b.verdict) - severity(a.verdict) || a.start - b.start) : [];
  const dim = active && hits.length === 0;
  const shown = hits.slice(0, 5);
  const st = stats(claims.map((c) => c.verdict));
  return (
    <div
      className={`group/tile relative flex flex-col rounded-2xl border border-line bg-surface shadow-[0_1px_0_rgba(0,0,0,0.03)] transition hover:border-ink-3/40 hover:shadow-md ${dim ? "opacity-40 hover:opacity-80" : ""} ${isFresh(fresh, id) ? "is-fresh" : ""}`}
      style={{ viewTransitionName: `vt-${id}` } as React.CSSProperties}
    >
      <Link href={href} data-tile className={`group flex flex-col rounded-2xl p-4 text-left ${active ? "" : "min-h-40"}`}>
        <div className="mb-1 flex items-start justify-between gap-3">
          <h3 className="text-[15px] leading-snug font-semibold text-balance">{title}</h3>
          <ArrowUpRight size={16} className="mt-0.5 shrink-0 text-ink-3 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-ink" />
        </div>
        {!active && <p className="line-clamp-2 text-[13px] leading-relaxed text-ink-2">{summary}</p>}
        <div className={active ? "pt-2" : "mt-auto pt-4"}>
          <VerdictBar st={st} />
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-xs text-ink-3">{meta}</span>
            <StatCounts st={st} />
          </div>
        </div>
      </Link>
      {shown.length > 0 && (
        <ul className="mx-2 mb-2 space-y-0.5 border-t border-line pt-2">
          {shown.map((c) => (
            <li key={c.id}>
              <Link
                href={paths.claim(sid, c.id)}
                className={`flex items-start gap-2.5 rounded-lg px-2 py-1.5 hover:bg-surface-2 ${isFresh(fresh, c.id) ? "is-fresh" : ""}`}
                title={c.text}
              >
                <span className="mt-[5px] h-3 w-[3px] shrink-0 rounded-full" style={{ background: verdictColor(c.verdict) }} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-[13px] leading-snug">{findingOf(c) || c.text}</span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-3">
                    <span className="font-medium" style={{ color: verdictColor(c.verdict) }}>{VERDICT_LABEL[c.verdict]}</span>
                    {aspectName && <>· <span className="truncate">{aspectName(c.aspectId)}</span></>}
                  </span>
                </span>
              </Link>
            </li>
          ))}
          {hits.length > shown.length && (
            <li>
              <Link href={href} className="block rounded-lg px-2 py-1.5 text-xs font-medium text-ink-2 hover:bg-surface-2 hover:text-ink">
                + {hits.length - shown.length} weitere
              </Link>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function LevelHeader({ id, kicker, title, summary, claims, children }: { id?: string; kicker: string; title: string; summary: string; claims: Claim[]; children?: React.ReactNode }) {
  const st = stats(claims.map((c) => c.verdict));
  return (
    <header
      className="mb-6 rounded-2xl border border-line bg-surface p-5 sm:p-6"
      style={id ? ({ viewTransitionName: `vt-${id}` } as React.CSSProperties) : undefined}
    >
      <div className="mb-1 text-[11px] font-semibold tracking-wider text-ink-3 uppercase">{kicker}</div>
      <h1 className="text-xl leading-tight font-semibold text-balance sm:text-2xl">{title}</h1>
      {summary && <p className="mt-2 max-w-3xl text-[14px] leading-relaxed text-ink-2">{summary}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <VerdictBar st={st} className="max-w-sm flex-1" />
        <StatCounts st={st} />
        <span className="text-xs text-ink-3">{claims.length} Fakten</span>
      </div>
      {children}
    </header>
  );
}

function SectionTitle({ children, count }: { children: React.ReactNode; count?: number }) {
  return (
    <h2 className="mb-3 flex items-baseline gap-2 text-[13px] font-semibold text-ink-2">
      {children}
      {count !== undefined && <span className="font-normal text-ink-3">{count}</span>}
    </h2>
  );
}

const grid = "grid grid-cols-1 items-start gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4";

// ---------------------------------------------------------------------------

function AspectTiles({ s, topicId }: { s: Snapshot; topicId: string }) {
  const sid = useSessionId();
  const { filter, sort } = useStore();
  const aspects = aspectsOf(s, topicId).map((a) => ({ a, claims: claimsOfAspect(s, a.id) }));
  if (sort === "critical") aspects.sort((x, y) => statsSeverity(stats(y.claims.map((c) => c.verdict))) - statsSeverity(stats(x.claims.map((c) => c.verdict))));
  else aspects.sort((x, y) => firstStart(x.claims) - firstStart(y.claims));
  return (
    <>
      <SectionTitle count={aspects.length}>Aspekte</SectionTitle>
      <div className={grid}>
        {aspects.map(({ a, claims }) => {
          const n = claims.filter((c) => matches(c, filter)).length;
          return (
            <Tile
              key={a.id}
              id={a.id}
              href={paths.aspect(sid, a.id)}
              title={a.title}
              summary={a.summary}
              meta={`${filter.mode === "all" && !filter.speakerId ? claims.length : `${n}/${claims.length}`} Fakten`}
              claims={claims}
            />
          );
        })}
      </div>
    </>
  );
}

export function SessionLevel({ s }: { s: Snapshot }) {
  const sid = useSessionId();
  const { filter, sort } = useStore();
  const view = useStore((x) => x.view);
  const topics = topicsSorted(s).map((t) => ({ t, claims: claimsOfTopic(s, t.id) }));
  if (sort === "critical") topics.sort((a, b) => statsSeverity(stats(b.claims.map((c) => c.verdict))) - statsSeverity(stats(a.claims.map((c) => c.verdict))));
  else topics.sort((a, b) => firstStart(a.claims) - firstStart(b.claims));
  return (
    <>
      <LevelHeader kicker="Folge" title={s.session.title} summary={s.session.summary} claims={s.claims} />
      {effectiveView(s, view) === "live" && <LivePanel s={s} />}
      {singleTopic(s) && <AspectTiles s={s} topicId={singleTopic(s)!.id} />}
      {!singleTopic(s) && <SectionTitle count={topics.length}>Themen</SectionTitle>}
      {!singleTopic(s) && <div className={grid}>
        {topics.map(({ t, claims }) => {
          const n = claims.filter((c) => matches(c, filter)).length;
          return (
            <Tile
              key={t.id}
              id={t.id}
              href={paths.topic(sid, t.id)}
              title={t.title}
              summary={t.summary}
              meta={`${aspectsOf(s, t.id).length} Aspekte · ${filter.mode === "all" && !filter.speakerId ? claims.length : `${n}/${claims.length}`} Fakten`}
              claims={claims}
              aspectName={(aid) => s.aspects.find((a) => a.id === aid)?.title ?? ""}
            />
          );
        })}
      </div>}
      {topics.length === 0 && (
        <Empty
          text={
            s.session.status === "error"
              ? "Die Verarbeitung ist abgebrochen – Details stehen oben in der Statuszeile."
              : s.session.source === "live" && !s.segments.length
                ? "Teile oben einen Browser-Tab mit dem Podcast. Der Text läuft sofort mit, die ersten Themen erscheinen nach etwa einer halben Minute."
                : s.session.mode === "follow" && s.session.status === "running"
                  ? "Starte oben den Player – die Themen erscheinen, während die Folge läuft."
                  : "Noch keine Themen erkannt – sobald gesprochen wird, erscheinen sie hier."
          }
        />
      )}
    </>
  );
}

export function TopicLevel({ s }: { s: Snapshot }) {
  const sid = useSessionId();
  const level = useLevel();
  const { filter, sort, mergedInto } = useStore();
  const { topic } = resolvePath(s, level, mergedInto);
  if (!topic) return <Missing />;
  const aspects = aspectsOf(s, topic.id).map((a) => ({ a, claims: claimsOfAspect(s, a.id) }));
  if (sort === "critical") aspects.sort((x, y) => statsSeverity(stats(y.claims.map((c) => c.verdict))) - statsSeverity(stats(x.claims.map((c) => c.verdict))));
  else aspects.sort((x, y) => firstStart(x.claims) - firstStart(y.claims));
  return (
    <>
      <LevelHeader id={topic.id} kicker="Thema" title={topic.title} summary={topic.summary} claims={claimsOfTopic(s, topic.id)} />
      <SectionTitle count={aspects.length}>Aspekte</SectionTitle>
      <div className={grid}>
        {aspects.map(({ a, claims }) => {
          const n = claims.filter((c) => matches(c, filter)).length;
          return (
            <Tile
              key={a.id}
              id={a.id}
              href={paths.aspect(sid, a.id)}
              title={a.title}
              summary={a.summary}
              meta={`${filter.mode === "all" && !filter.speakerId ? claims.length : `${n}/${claims.length}`} Fakten`}
              claims={claims}
            />
          );
        })}
      </div>
      <SiblingPager />
    </>
  );
}

export function AspectLevel({ s }: { s: Snapshot }) {
  const level = useLevel();
  const { filter, sort, mergedInto } = useStore();
  const { aspect, topic } = resolvePath(s, level, mergedInto);
  if (!aspect) return <Missing />;
  const claims = claimsOfAspect(s, aspect.id);
  const shown = [...claims];
  if (sort === "critical") shown.sort((a, b) => severity(b.verdict) - severity(a.verdict) || b.checkworthiness - a.checkworthiness);
  return (
    <>
      <LevelHeader id={aspect.id} kicker={`Aspekt · ${topic?.title ?? ""}`} title={aspect.title} summary={aspect.summary} claims={claims} />
      <SectionTitle count={claims.length}>Überprüfbare Fakten</SectionTitle>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {shown.map((c) => (
          <ClaimCard key={c.id} s={s} c={c} dim={!matches(c, filter)} />
        ))}
      </div>
      {claims.length === 0 && <Empty text="Zu diesem Aspekt wurden noch keine überprüfbaren Fakten genannt." />}
      <SiblingPager />
    </>
  );
}

function ClaimCard({ s, c, dim }: { s: Snapshot; c: Claim; dim: boolean }) {
  const sid = useSessionId();
  const fresh = useStore((x) => x.fresh);
  const notify = useStore((x) => x.notify);
  return (
    <Link
      href={paths.claim(sid, c.id)}
      data-tile
      className={`group relative flex flex-col gap-3 overflow-hidden rounded-2xl border border-line bg-surface p-4 pl-5 transition hover:-translate-y-0.5 hover:shadow-md ${dim ? "opacity-40 hover:opacity-80" : ""} ${isFresh(fresh, c.id) ? "is-fresh" : ""}`}
      style={{ viewTransitionName: `vt-${c.id}` } as React.CSSProperties}
    >
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: verdictColor(c.verdict) }} />
      <div className="flex items-start justify-between gap-3">
        <VerdictBadge v={c.verdict} />
        <ArrowUpRight size={16} className="shrink-0 text-ink-3 transition group-hover:text-ink" />
      </div>
      {findingOf(c) ? (
        <>
          <p className="text-[15px] leading-snug font-semibold text-pretty">{findingOf(c)}</p>
          <p className="line-clamp-2 text-[13px] leading-relaxed text-ink-3">
            <span className="font-medium">Behauptet:</span> {c.text}
          </p>
        </>
      ) : (
        <p className="text-[15px] leading-snug font-medium text-pretty">{c.text}</p>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
        <Relevance value={c.checkworthiness} showLabel={false} />
        <SpeakerTag s={s} id={c.speakerId} />
        <TimeButton t={c.start} />
        {c.sources.length > 0 && <span>{c.sources.length} {c.sources.length === 1 ? "Quelle" : "Quellen"}</span>}
        {c.verdict === "unchecked" && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void requestCheck(s.session.id, c.id, notify);
            }}
            className="ml-auto inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent"
          >
            <Search size={12} /> Prüfen
          </button>
        )}
      </div>
    </Link>
  );
}

export function ClaimLevel({ s }: { s: Snapshot }) {
  const level = useLevel();
  const { mergedInto, notify } = useStore();
  const { claim: c, aspect } = resolvePath(s, level, mergedInto);
  if (!c) return <Missing />;
  const segs = s.segments.filter((x) => x.start >= c.start - 30 && x.start <= c.start + 30);
  const conf = c.confidence;
  return (
    <>
      <FactNavigator s={s} current={c} />
      <article className="mb-6 overflow-hidden rounded-2xl border border-line bg-surface" style={{ viewTransitionName: `vt-${c.id}` } as React.CSSProperties}>
        <div className="h-1.5" style={{ background: verdictColor(c.verdict) }} />
        <div className="p-5 sm:p-7">
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <VerdictBadge v={c.verdict} size="lg" />
            {conf !== null && (
              <span className="inline-flex items-center gap-2 text-xs text-ink-3" title="Wie sicher ist das Urteil?">
                Sicherheit
                <span className="relative h-1.5 w-20 overflow-hidden rounded-full bg-surface-2">
                  <span className="absolute inset-y-0 left-0 rounded-full bg-ink-2" style={{ width: `${Math.round(conf * 100)}%` }} />
                </span>
                {Math.round(conf * 100)} %
              </span>
            )}
            <Relevance value={c.checkworthiness} />
            <span className="text-xs text-ink-3">· {aspect?.title}</span>
          </div>
          {findingOf(c) ? (
            <>
              <h1 className="text-xl leading-snug font-semibold text-pretty sm:text-2xl">{findingOf(c)}</h1>
              <p className="mt-3 text-[15px] leading-relaxed text-ink-2">
                <span className="mr-1.5 text-[11px] font-semibold tracking-wider text-ink-3 uppercase">Behauptet wurde</span>
                {c.text}
              </p>
            </>
          ) : (
            <h1 className="text-xl leading-snug font-semibold text-pretty sm:text-2xl">{c.text}</h1>
          )}

          <figure className="mt-5 rounded-xl bg-surface-2/70 p-4">
            <Quote size={16} className="mb-1 text-ink-3" />
            <blockquote className="text-[15px] leading-relaxed italic">„{c.quote}“</blockquote>
            <figcaption className="mt-2 flex items-center gap-3 text-xs">
              <SpeakerTag s={s} id={c.speakerId} />
              <TimeButton t={c.start} />
            </figcaption>
          </figure>

          <section className="mt-6">
            <h2 className="mb-2 text-[13px] font-semibold text-ink-2">Begründung</h2>
            <p className="max-w-3xl text-[15px] leading-relaxed">
              {c.reasoning ||
                (c.verdict === "pending" ? "Die Prüfung läuft – Claude recherchiert gerade …" : c.verdict === "unchecked" ? "Dieser Fakt wurde noch nicht geprüft." : "–")}
            </p>
          </section>

          {c.sources.length > 0 && (
            <section className="mt-6">
              <h2 className="mb-2 text-[13px] font-semibold text-ink-2">Quellen</h2>
              <ul className="grid gap-2 sm:grid-cols-2">
                {c.sources.map((src, i) => (
                  <li key={i}>
                    <a href={src.url} target="_blank" rel="noreferrer" className="group flex items-start gap-3 rounded-xl border border-line p-3 hover:border-accent">
                      <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-surface-2 text-[11px] font-semibold text-ink-2">{i + 1}</span>
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium group-hover:text-accent">{src.title}</span>
                        <span className="block truncate text-xs text-ink-3">{src.url.replace(/^https?:\/\//, "")}</span>
                        {src.snippet && <span className="mt-1 block text-xs text-ink-2">{src.snippet}</span>}
                      </span>
                      <ExternalLink size={13} className="ml-auto shrink-0 text-ink-3" />
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="mt-6 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void requestCheck(s.session.id, c.id, notify)}
              disabled={c.verdict === "not_checkable" || c.verdict === "pending"}
              className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-[13px] font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-40"
            >
              <RefreshCw size={13} /> {c.verdict === "unchecked" ? "Jetzt prüfen" : "Erneut prüfen"}
            </button>
          </div>
        </div>
      </article>

      <section className="mb-6">
        <SectionTitle>Im Gespräch (±30 s)</SectionTitle>
        <div className="space-y-1 rounded-2xl border border-line bg-surface p-3">
          {segs.map((x) => (
            <div key={x.id} className={`flex gap-3 rounded-lg px-2 py-1.5 text-[14px] leading-relaxed ${x.id === c.segmentId ? "bg-accent/10" : "text-ink-2"}`}>
              <span className="w-12 shrink-0 pt-0.5 font-mono text-[11px] text-ink-3 tabular-nums">{fmtTime(x.start)}</span>
              <span className="w-16 shrink-0 truncate pt-px text-xs">
                <SpeakerTag s={s} id={x.speakerId} />
              </span>
              <span>{x.text}</span>
            </div>
          ))}
        </div>
      </section>
      <SiblingPager />
    </>
  );
}

// ---------------------------------------------------------------------------

/**
 * Leiste über der Faktansicht: Schließen (zurück zum Ausgangspunkt),
 * vor/zurück über alle Fakten der Folge (respektiert den Filter) und eine Liste zum Springen.
 */
function FactNavigator({ s, current }: { s: Snapshot; current: Claim }) {
  const sid = useSessionId();
  const go = useGo();
  const { filter, returnTo } = useStore();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const seq = factSequence(s, filter, current.id);
  const ids = seq.claims.map((c) => c.id);
  const i = ids.indexOf(current.id);
  const prev = seq.claims[i - 1];
  const next = seq.claims[i + 1];
  const aspect = s.aspects.find((a) => a.id === current.aspectId);
  const topic = s.topics.find((t) => t.id === aspect?.topicId);

  const back = returnTo ?? (aspect ? paths.aspect(sid, aspect.id) : paths.session(sid));
  const backLabel = (() => {
    const m = back.match(/\/(t|a)\/([^/]+)$/);
    if (!m) return "Übersicht";
    if (m[1] === "t") return s.topics.find((t) => t.id === m[2])?.title ?? "Thema";
    return s.aspects.find((a) => a.id === m[2])?.title ?? "Aspekt";
  })();

  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const cur = list?.querySelector<HTMLElement>("[data-current]");
    if (list && cur) list.scrollTop = cur.offsetTop - list.clientHeight / 2;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), setOpen(false));
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  const groups = topicsSorted(s)
    .map((t) => ({ t, claims: seq.claims.filter((c) => s.aspects.find((a) => a.id === c.aspectId)?.topicId === t.id) }))
    .filter((g) => g.claims.length);
  const btn = "inline-flex h-9 items-center gap-1 rounded-full border border-line bg-surface px-3 text-[13px] font-medium text-ink-2 hover:border-ink-3/50 hover:text-ink disabled:pointer-events-none disabled:opacity-35";

  return (
    <div className="sticky top-[calc(var(--hdr,110px)+8px)] z-20 mb-4" ref={box}>
      <div className="flex items-center gap-2 rounded-full border border-line bg-bg/90 p-1.5 shadow-sm backdrop-blur-md">
        <button onClick={() => go(back, "out")} className={`${btn} min-w-0 pl-2.5`} title={`Zurück zu „${backLabel}“ (Esc)`}>
          <X size={15} className="shrink-0" />
          <span className="hidden truncate sm:inline">Zurück zu {backLabel}</span>
          <span className="sm:hidden">Schließen</span>
        </button>

        <div className="ml-auto flex items-center gap-1.5">
          <button disabled={!prev} onClick={() => prev && go(paths.claim(sid, prev.id), "prev")} className={btn} title={prev ? `Vorheriger Fakt: ${prev.text} (←)` : undefined}>
            <ChevronLeft size={16} />
            <span className="hidden md:inline">Vorheriger</span>
          </button>
          <button onClick={() => setOpen(!open)} aria-expanded={open} className={`${btn} tabular-nums`} title="Alle Fakten anzeigen">
            <List size={14} />
            {i + 1} / {ids.length}
            {seq.filtered && <span className="hidden text-ink-3 sm:inline">· gefiltert</span>}
            <ChevronDown size={14} />
          </button>
          <button disabled={!next} onClick={() => next && go(paths.claim(sid, next.id), "next")} className={btn} title={next ? `Nächster Fakt: ${next.text} (→)` : undefined}>
            <span className="hidden md:inline">Nächster</span>
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
      {open && (
        <div ref={listRef} className="absolute top-full right-0 left-0 z-30 mt-2 max-h-[60vh] overflow-auto rounded-2xl border border-line bg-surface p-2 shadow-2xl scrollbar-thin sm:left-auto sm:w-[30rem]">
          <div className="px-2 pt-1 pb-2 text-[11px] text-ink-3">
            {seq.filtered ? "Fakten im aktuellen Filter" : "Alle Fakten der Folge"} · {topic?.title} › {aspect?.title}
          </div>
          {groups.map(({ t, claims }) => (
            <div key={t.id} className="mb-1">
              <div className="sticky top-0 bg-surface px-2 py-1 text-[11px] font-semibold tracking-wide text-ink-3 uppercase">{t.title}</div>
              {claims.map((c) => (
                <button
                  key={c.id}
                  data-current={c.id === current.id ? "" : undefined}
                  onClick={() => {
                    setOpen(false);
                    go(paths.claim(sid, c.id), "jump");
                  }}
                  className={`flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] ${c.id === current.id ? "bg-surface-2 font-semibold" : "hover:bg-surface-2"}`}
                >
                  <span className="mt-[5px] h-3 w-[3px] shrink-0 rounded-full" style={{ background: verdictColor(c.verdict) }} />
                  <span className="line-clamp-2 flex-1">{findingOf(c) || c.text}</span>
                  <span className="shrink-0 text-[11px] text-ink-3">{VERDICT_LABEL[c.verdict]}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Vorheriges / Nächstes auf derselben Ebene. */
export function SiblingPager() {
  const sid = useSessionId();
  const level = useLevel();
  const snap = useStore((x) => x.snap);
  const mergedInto = useStore((x) => x.mergedInto);
  const filter = useStore((x) => x.filter);
  if (!snap) return null;
  const sib = siblingsOf(snap, level, mergedInto, filter);
  if (!sib || !sib.current || sib.ids.length < 2) return null;
  const i = sib.ids.indexOf(sib.current);
  const titleOf = (id: string) =>
    sib.kind === "topic" ? snap.topics.find((t) => t.id === id)?.title : sib.kind === "aspect" ? snap.aspects.find((a) => a.id === id)?.title : snap.claims.find((c) => c.id === id)?.text;
  const href = (id: string) => (sib.kind === "topic" ? paths.topic(sid, id) : sib.kind === "aspect" ? paths.aspect(sid, id) : paths.claim(sid, id));
  const prev = sib.ids[i - 1];
  const next = sib.ids[i + 1];
  const noun = { topic: "Thema", aspect: "Aspekt", claim: "Fakt" }[sib.kind];
  const cell = "group flex min-w-0 flex-1 flex-col rounded-xl border border-line bg-surface px-4 py-3 hover:border-ink-3/50";
  return (
    <nav className="mt-8 flex items-stretch gap-3" aria-label={`Weitere ${noun}`}>
      {prev ? (
        <Link href={href(prev)} dir="prev" className={cell}>
          <span className="flex items-center gap-1 text-[11px] text-ink-3"><ChevronLeft size={12} /> Voriger {noun}</span>
          <span className="truncate text-[13px] font-medium">{titleOf(prev)}</span>
        </Link>
      ) : (
        <div className="flex-1" />
      )}
      <div className="hidden shrink-0 items-center px-2 text-xs text-ink-3 tabular-nums sm:flex">
        {i + 1} / {sib.ids.length}
      </div>
      {next ? (
        <Link href={href(next)} dir="next" className={`${cell} items-end text-right`}>
          <span className="flex items-center gap-1 text-[11px] text-ink-3">Nächster {noun} <ChevronRight size={12} /></span>
          <span className="max-w-full truncate text-[13px] font-medium">{titleOf(next)}</span>
        </Link>
      ) : (
        <div className="flex-1" />
      )}
    </nav>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="rounded-2xl border border-dashed border-line p-10 text-center text-sm text-ink-3">{text}</div>;
}

function Missing() {
  const sid = useSessionId();
  return (
    <div className="rounded-2xl border border-dashed border-line p-10 text-center text-sm text-ink-3">
      Dieses Element gibt es nicht mehr.{" "}
      <Link href={paths.session(sid)} dir="out" className="text-accent underline">
        Zur Übersicht
      </Link>
    </div>
  );
}

export { VERDICT_LABEL, Link };

// ---------------------------------------------------------------------------

/**
 * Live-Ansicht über den Themen: worüber gerade gesprochen wird und was mit den Fakten passiert
 * (erkannt → wird geprüft → Ergebnis), neueste oben.
 */
function LivePanel({ s }: { s: Snapshot }) {
  const sid = useSessionId();
  const feed = useStore((x) => x.feed);
  const fresh = useStore((x) => x.fresh);
  const notify = useStore((x) => x.notify);

  // Aktuelles Thema: Aspekt des zuletzt gesagten Fakts – es sei denn, ein Thema ist danach neu dazugekommen
  const lastClaim = s.claims.reduce<Claim | null>((m, c) => (!m || c.start > m.start ? c : m), null);
  const newestTopicId = Object.entries(feed)
    .filter(([id, e]) => e.kind === "topic" && s.topics.some((t) => t.id === id))
    .sort((a, b) => b[1].at - a[1].at)[0];
  let aspect = lastClaim ? s.aspects.find((a) => a.id === lastClaim.aspectId) : undefined;
  let topic = aspect ? s.topics.find((t) => t.id === aspect!.topicId) : undefined;
  if (newestTopicId && (!lastClaim || newestTopicId[1].at > (feed[lastClaim.id]?.at ?? 0))) {
    topic = s.topics.find((t) => t.id === newestTopicId[0]);
    aspect = undefined;
  }
  const lastText = s.interim?.text || s.segments.at(-1)?.text || "";

  const items = Object.entries(feed)
    .map(([id, e]) => ({ id, ...e }))
    .filter((e) => (e.kind === "topic" ? s.topics.some((t) => t.id === e.id) : s.claims.some((c) => c.id === e.id && c.verdict !== "not_checkable")))
    .sort((a, b) => b.at - a.at)
    .slice(0, 8);

  const running = s.session.status === "running";
  const checking = s.claims.filter((c) => c.verdict === "pending").length;
  const checked = s.claims.filter(hasResult).length;
  const detected = s.claims.filter((c) => c.verdict !== "not_checkable").length;

  return (
    <section className="mb-6 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
      <div className="flex flex-col rounded-2xl border border-line bg-surface p-5">
        <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-ink-3 uppercase">
          {running ? (
            <>
              <span className="size-2 animate-pulse rounded-full bg-bad" /> Gerade im Gespräch
            </>
          ) : (
            "Zuletzt besprochen"
          )}
        </div>
        {topic ? (
          <Link href={paths.topic(sid, topic.id)} className={`group block rounded-xl ${isFresh(fresh, topic.id) ? "is-fresh" : ""}`}>
            <h2 className="text-lg leading-snug font-semibold text-balance group-hover:underline">{topic.title}</h2>
            {aspect && <div className="mt-0.5 text-[13px] text-ink-2">› {aspect.title}</div>}
            {(aspect?.summary || topic.summary) && <p className="mt-2 line-clamp-3 text-[13px] leading-relaxed text-ink-2">{aspect?.summary || topic.summary}</p>}
          </Link>
        ) : (
          <p className="text-[14px] text-ink-2">Das erste Thema erscheint nach etwa einer halben Minute Gespräch.</p>
        )}
        {lastText && (
          <p className="mt-4 line-clamp-2 border-t border-line pt-3 text-[13px] leading-relaxed text-ink-3 italic">„{lastText.slice(-220)}“</p>
        )}
        <div className="mt-auto flex flex-wrap gap-x-4 gap-y-1 pt-4 text-xs text-ink-3 tabular-nums">
          <span>{s.topics.length} Themen</span>
          <span>{detected} Fakten erkannt</span>
          <span>{checked} geprüft</span>
          {checking > 0 && (
            <span className="inline-flex items-center gap-1 text-pending">
              <RefreshCw size={11} className="animate-spin" /> {checking} in Prüfung
            </span>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-line bg-surface p-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 pt-2 pb-1">
          <span className="text-[11px] font-semibold tracking-wider text-ink-3 uppercase">{running ? "Live-Ticker" : "Verlauf"}</span>
          {s.session.source !== "demo" && (
            <span className="ml-auto flex items-center gap-2 text-[11px] text-ink-3">
              Automatisch prüfen <CheckLevelPicker compact onSaved={notify} />
            </span>
          )}
        </div>
        {items.length === 0 && <p className="px-3 py-4 text-[13px] text-ink-3">Hier erscheinen neue Themen und Fakten, sobald sie erkannt werden.</p>}
        <ul>
          {items.map((e) => {
            if (e.kind === "topic") {
              const t = s.topics.find((x) => x.id === e.id)!;
              return (
                <li key={e.id}>
                  <Link href={paths.topic(sid, t.id)} className={`flex items-start gap-3 rounded-xl px-3 py-2 hover:bg-surface-2 ${isFresh(fresh, t.id) ? "is-fresh" : ""}`}>
                    <Sparkles size={15} className="mt-0.5 shrink-0 text-accent" />
                    <span className="min-w-0">
                      <span className="block text-[11px] font-medium text-accent">Neues Thema</span>
                      <span className="block text-[14px] leading-snug font-semibold">{t.title}</span>
                    </span>
                  </Link>
                </li>
              );
            }
            const c = s.claims.find((x) => x.id === e.id)!;
            const f = findingOf(c);
            return (
              <li key={e.id}>
                <Link href={paths.claim(sid, c.id)} className={`flex items-start gap-3 rounded-xl px-3 py-2 hover:bg-surface-2 ${isFresh(fresh, c.id) ? "is-fresh" : ""}`}>
                  {c.verdict === "pending" ? (
                    <RefreshCw size={15} className="mt-0.5 shrink-0 animate-spin text-pending" />
                  ) : (
                    <span className="mt-1 h-3.5 w-[3px] shrink-0 rounded-full" style={{ background: verdictColor(c.verdict) }} />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                    <span className="block text-[11px] font-medium" style={{ color: c.verdict === "unchecked" ? "var(--ink-3)" : verdictColor(c.verdict) }}>
                      {c.verdict === "pending" ? "Wird geprüft …" : c.verdict === "unchecked" ? "Fakt erkannt" : VERDICT_LABEL[c.verdict]}
                    </span>
                      <Relevance value={c.checkworthiness} showLabel={false} />
                    </span>
                    {f ? (
                      <>
                        <span className="block text-[14px] leading-snug font-semibold">{f}</span>
                        <span className="mt-0.5 block line-clamp-1 text-[12px] text-ink-3">Behauptet: {c.text}</span>
                      </>
                    ) : (
                      <span className="block text-[14px] leading-snug">{c.text}</span>
                    )}
                  </span>
                  {c.verdict === "unchecked" && (
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        void requestCheck(s.session.id, c.id, notify);
                      }}
                      className="shrink-0 rounded-full border border-line px-2.5 py-1 text-xs font-medium text-ink-2 hover:border-accent hover:text-accent"
                    >
                      Prüfen
                    </button>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
