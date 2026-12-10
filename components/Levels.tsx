"use client";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, FileText, List, Play, Quote, RefreshCw, Search, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import type { Claim, ConversationTopic, ConversationSubject, Snapshot, Support, TopicReview } from "@/lib/types";
import {
  assessedMembers,
  assessmentOf,
  assessmentStale,
  aspectsOf,
  claimsOfAspect,
  claimsOfTopic,
  centralClaim,
  contextAt,
  isOpenClaim,
  tickerAt,
  conversationTopic,
  subjectKey,
  findingOf,
  firstStart,
  followsPlayer,
  hasResult,
  fmtTime,
  matches,
  researchGroupKey,
  severity,
  segmentSpeakerLabel,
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
import { Overview } from "./Overview";
import { RefreshRing, pollSchedule, useSchedule } from "./RefreshRing";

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

export function SpeakerTag({ s, id, segmentId }: { s: Snapshot; id: string; segmentId?: string | null }) {
  const sp = s.speakers.find((x) => x.id === id);
  const seg = segmentId ? s.segments.find((x) => x.id === segmentId) : undefined;
  const clip = seg?.kind === "clip";
  return (
    <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: clip ? "var(--ink-2)" : `var(--sp${(sp?.color ?? 0) % 4})` }}>
      <span className="size-1.5 rounded-full" style={{ background: "currentColor" }} />
      {seg ? segmentSpeakerLabel(s, seg) : speakerName(s, id)}
    </span>
  );
}

export function TimeButton({ t }: { t: number }) {
  const seekTo = useStore((s) => s.seekTo);
  // Live gibt es kein Audio zum Abspielen: der Klick springt nur im Transkript
  const live = useStore((s) => s.snap?.session.mode === "live");
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        seekTo(t);
      }}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] text-ink-2 tabular-nums hover:bg-surface-2 hover:text-ink"
      title={live ? "Zur Textstelle im Transkript" : "Zu dieser Stelle springen"}
    >
      {live ? <FileText size={10} /> : <Play size={10} fill="currentColor" />}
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
  parts,
}: {
  id: string;
  href: string;
  title: string;
  summary: string;
  meta: string;
  claims: Claim[];
  /** Auf Folgen-Ebene: zeigt bei Treffern das Unterthema dazu an */
  aspectName?: (aspectId: string) => string;
  /** Auf Folgen-Ebene: die Unterthemen, damit sie schon in der Übersicht stehen */
  parts?: { id: string; href: string; title: string; count: number }[];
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
      <Link href={href} data-tile className={`group flex flex-col rounded-2xl p-4 text-left ${active || parts ? "" : "min-h-40"}`}>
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
      {!active && !!parts?.length && (
        <ul aria-label={`Unterthemen von ${title}`} className="mx-2 mb-2 space-y-0.5 border-t border-line pt-2">
          {parts.map((p) => (
            <li key={p.id}>
              <Link href={p.href} className={`flex items-baseline justify-between gap-3 rounded-lg px-2 py-1 text-[13px] leading-snug hover:bg-surface-2 ${isFresh(fresh, p.id) ? "is-fresh" : ""}`}>
                <span className="min-w-0">{p.title}</span>
                <span className="shrink-0 text-xs text-ink-3">{p.count}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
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

const HEADER_KEY = "faktencheck.headerCollapsed";

function useHeaderCollapsed(): [boolean, (v: boolean) => void] {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(HEADER_KEY) === "1");
    } catch {}
  }, []);
  const set = (v: boolean) => {
    setCollapsed(v);
    try {
      localStorage.setItem(HEADER_KEY, v ? "1" : "0");
    } catch {}
  };
  return [collapsed, set];
}

function LevelHeader({ id, kicker, title, summary, claims, children }: { id?: string; kicker: string; title: string; summary: string; claims: Claim[]; children?: React.ReactNode }) {
  const st = stats(claims.map((c) => c.verdict));
  const [collapsed, setCollapsed] = useHeaderCollapsed();
  const style = id ? ({ viewTransitionName: `vt-${id}` } as React.CSSProperties) : undefined;
  const toggle = (
    <button
      type="button"
      onClick={() => setCollapsed(!collapsed)}
      title={collapsed ? "Details anzeigen" : "Einklappen"}
      aria-label={collapsed ? "Details anzeigen" : "Einklappen"}
      aria-expanded={!collapsed}
      className="-m-1.5 shrink-0 rounded-full p-1.5 text-ink-3 hover:bg-line/60 hover:text-ink"
    >
      <ChevronDown className={`size-4 transition-transform ${collapsed ? "" : "rotate-180"}`} />
    </button>
  );
  if (collapsed) {
    return (
      <header className="mb-4 flex items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-2.5 sm:px-5" style={style}>
        <span className="max-w-[30%] shrink-0 truncate text-[11px] font-semibold tracking-wider text-ink-3 uppercase">{kicker}</span>
        <button type="button" onClick={() => setCollapsed(false)} className="min-w-0 flex-1 truncate text-left text-[15px] font-semibold">
          {title}
        </button>
        <div className="hidden w-32 shrink-0 md:block">
          <VerdictBar st={st} />
        </div>
        <StatCounts st={st} />
        {toggle}
      </header>
    );
  }
  return (
    <header className="mb-6 rounded-2xl border border-line bg-surface p-5 sm:p-6" style={style}>
      <div className="mb-1 flex items-start justify-between gap-3">
        <div className="text-[11px] font-semibold tracking-wider text-ink-3 uppercase">{kicker}</div>
        {toggle}
      </div>
      <h1 className="text-xl leading-tight font-semibold text-balance sm:text-2xl">{title}</h1>
      {summary && <p className="mt-2 max-w-3xl text-[14px] leading-relaxed text-ink-2">{summary}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <VerdictBar st={st} className="max-w-sm flex-1" />
        <StatCounts st={st} />
        <span className="text-xs text-ink-3">{claims.length} Aussagen</span>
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
      <SectionTitle count={aspects.length}>Unterthemen</SectionTitle>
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
              meta={`${filter.mode === "all" && !filter.speakerId ? claims.length : `${n}/${claims.length}`} Aussagen`}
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
  if (effectiveView(s, view) === "overview") return <Overview s={s} />;
  if (followsPlayer(s) && effectiveView(s, view) === "live") {
    return <ConversationTicker s={s} playback />;
  }
  return (
    <>
      {effectiveView(s, view) === "live" && <ConversationTicker s={s} />}
      <LevelHeader kicker="Folge" title={s.session.title} summary={s.session.summary} claims={s.claims} />
      {effectiveView(s, view) !== "live" && <DetailControl s={s} />}
      {singleTopic(s) && <HistoricalReviews reviews={singleTopic(s)?.historicalReviews} />}
      {singleTopic(s) && <AspectTiles s={s} topicId={singleTopic(s)!.id} />}
      {!singleTopic(s) && <SectionTitle count={topics.length}>Themenbereiche</SectionTitle>}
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
              meta={`${aspectsOf(s, t.id).length} Unterthemen · ${filter.mode === "all" && !filter.speakerId ? claims.length : `${n}/${claims.length}`} Aussagen`}
              claims={claims}
              aspectName={(aid) => s.aspects.find((a) => a.id === aid)?.title ?? ""}
              parts={aspectsOf(s, t.id)
                .map((a) => ({ a, claims: claimsOfAspect(s, a.id) }))
                .sort((x, y) => firstStart(x.claims) - firstStart(y.claims))
                .map(({ a, claims }) => ({ id: a.id, href: paths.aspect(sid, a.id), title: a.title, count: claims.length }))}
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
  const context = contextAt(s, { ownerId: topic.id, researchGroup: null });
  const aspects = aspectsOf(s, topic.id).map((a) => ({ a, claims: claimsOfAspect(s, a.id) }));
  if (sort === "critical") aspects.sort((x, y) => statsSeverity(stats(y.claims.map((c) => c.verdict))) - statsSeverity(stats(x.claims.map((c) => c.verdict))));
  else aspects.sort((x, y) => firstStart(x.claims) - firstStart(y.claims));
  return (
    <>
      <LevelHeader id={topic.id} kicker="Themenbereich" title={topic.title} summary={context?.text || topic.summary} claims={claimsOfTopic(s, topic.id)} />
      <TopicActions key={topic.id} s={s} topicId={topic.id} members={claimsOfTopic(s, topic.id).filter(c => matches(c, filter))} />
      <HistoricalReviews reviews={topic.historicalReviews} />
      <SectionTitle count={aspects.length}>Unterthemen</SectionTitle>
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
              meta={`${filter.mode === "all" && !filter.speakerId ? claims.length : `${n}/${claims.length}`} Aussagen`}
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
  const shown = claims.filter(c => matches(c, filter));
  if (sort === "critical") shown.sort((a, b) => severity(b.verdict) - severity(a.verdict) || b.checkworthiness - a.checkworthiness);
  const groups = new Map<string, Claim[]>();
  for (const c of shown) {
    const key = researchGroupKey(c);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }
  const side = shown.filter((c) => c.aside && !c.researchGroup);
  return (
    <>
      <LevelHeader id={aspect.id} kicker={`Unterthema · ${topic?.title ?? ""}`} title={aspect.title} summary={aspect.summary} claims={claims} />
      <DetailControl key={aspect.id} s={s} aspectId={aspect.id} />
      <SectionTitle count={shown.length}>Aussagen</SectionTitle>
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
        {Array.from(groups, ([key, members]) => members[0].researchGroup
          ? <div key={key} className="lg:col-span-2"><ConversationTopicFromClaims s={s} members={members} /></div>
          : !members[0].aside && <ClaimCard key={key} s={s} c={members[0]} dim={!matches(members[0], filter)} />)}
      </div>
      <Aside count={side.length}>
        <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
          {side.map((c) => <ClaimCard key={c.id} s={s} c={c} dim={!matches(c, filter)} />)}
        </div>
      </Aside>
      {claims.length === 0 && <Empty text="Zu diesem Unterthema wurden noch keine überprüfbaren Aussagen genannt." />}
      <SiblingPager />
    </>
  );
}

/** Beiwerk: erfasst, aber erst auf Wunsch sichtbar. */
function Aside({ count, children }: { count: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!count) return null;
  return (
    <div className="mt-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink">
        <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
        Beiwerk ({count})
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

function HistoricalReviews({ reviews }: { reviews?: TopicReview[] }) {
  return reviews?.map((r, i) => <details key={i} className="my-3 rounded-xl border border-line p-3 text-sm">
    <summary className="cursor-pointer font-medium">Frühere Themenprüfung{r.checkedAt && ` vom ${new Date(r.checkedAt).toLocaleDateString("de-DE")}`}</summary>
    <p className="my-2">Damals geprüfter Wortlaut: „{r.statement}“</p>
    <VerdictBadge v={r.verdict} /> {r.finding}
    <p className="my-2 text-ink-2">{r.reasoning}</p>
    {r.sources.map((src, n) => <a key={n} className="mr-3 underline" href={src.url} target="_blank" rel="noreferrer">{src.title}</a>)}
  </details>);
}

function TopicCheck({ s, topicId, members, subject, through, grouped = false }: {
  s: Snapshot; topicId: string; members: Claim[]; subject?: ConversationSubject; through?: number; grouped?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const notify = useStore(x => x.notify);
  const open = members.filter(c => isOpenClaim(c) && !c.aside);
  if (s.session.source === "demo") return null;
  async function check() {
    setBusy(true);
    try {
      const response = await fetch(`/api/sessions/${s.session.id}/topics/${topicId}/check`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ claimIds: open.map(c => c.id), through, subject: subject && { ownerId: subject.ownerId, researchGroup: subject.researchGroup } }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Themenprüfung fehlgeschlagen.");
      notify(result.queued ? `Zur gemeinsamen Prüfung vorgemerkt: ${result.queued}.` : "Alle Aussagen sind bereits in Prüfung oder geprüft.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Themenprüfung fehlgeschlagen.");
    } finally { setBusy(false); }
  }
  return <button type="button" disabled={busy || open.length === 0} onClick={() => void check()} title={open.length ? `Die ${open.length} offenen Aussagen dieses Themas gemeinsam prüfen` : "Alle Aussagen sind schon in Prüfung oder geprüft"}
    className={grouped ? GROUP_BTN + " text-accent" : "shrink-0 rounded-full border border-accent/40 bg-surface px-3 py-1 text-xs font-medium text-accent disabled:opacity-50"}>
    {busy ? <RefreshCw size={12} className="animate-spin" /> : <Search size={12} />}
    Thema prüfen{" "}<span className="-ml-1 inline-block min-w-[3.5ch] text-left tabular-nums">({open.length})</span>
  </button>;
}

/** Ein Knopf innerhalb einer Knopfgruppe (`ActionGroup`). */
const GROUP_BTN = "inline-flex h-full shrink-0 items-center gap-1.5 whitespace-nowrap px-3 text-xs font-medium hover:bg-surface-2 disabled:opacity-50 disabled:hover:bg-transparent";

/** Zusammengehörige Bedienknöpfe als eine Leiste. */
function ActionGroup({ children }: { children: React.ReactNode }) {
  return <div role="group" aria-label="Bearbeiten" className="inline-flex h-7 shrink-0 items-stretch divide-x divide-line overflow-hidden rounded-full border border-line bg-surface empty:hidden">{children}</div>;
}

/** Auf Wunsch genauer gliedern: ein Bereich oder die ganze Folge, optional mit eigener Vorgabe. */
export function DetailControl({ className = "mb-3", ...p }: DetailProps & { className?: string }) {
  const { button, panel } = useDetailControl(p);
  if (!button) return null;
  return <div className={className}>{button}{panel}</div>;
}

type DetailProps = { s: Snapshot; topicId?: string; aspectId?: string; through?: number; grouped?: boolean; short?: boolean };

/** Knopf und aufklappbares Feld getrennt, damit der Knopf in einer Leiste stehen und das Feld darunter die volle Breite nutzen kann. */
function useDetailControl({ s, topicId, aspectId, through, grouped = false, short = false }: DetailProps): { button: React.ReactNode; panel: React.ReactNode } {
  const [open, setOpen] = useState(false);
  const [wish, setWish] = useState("");
  const [mode, setMode] = useState<"finer" | "tidy" | "review">("finer");
  const [busy, setBusy] = useState<"finer" | "tidy" | "review" | null>(null);
  const notify = useStore(x => x.notify);
  if (s.session.source === "demo" || !s.claims.length) return { button: null, panel: null };
  const whole = !topicId && !aspectId;
  const unreviewed = Math.max(0, s.session.analyzedUntil - (s.session.reviewedUntil ?? 0));
  const reviewSpan = unreviewed >= 30 ? unreviewed : s.session.analyzedUntil;
  const cents = mode === "tidy" ? 5 : mode === "review" ? Math.max(1, Math.ceil(reviewSpan / 600)) * 5 : Math.max(1, Math.ceil(s.session.analyzedUntil / 480)) * 5;

  async function run() {
    setBusy(mode);
    setOpen(false);
    try {
      const response = await fetch(`/api/sessions/${s.session.id}/detail`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topicId, aspectId, wish, mode, through: Number.isFinite(through) ? through : undefined }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Die Überarbeitung ist fehlgeschlagen.");
      const parts = [
        result.merged && `${result.merged} zusammengeführt`,
        result.topics && `${result.topics} neue Themen`,
        result.aspects && `${result.aspects} neue Unterthemen`,
        result.claims && `${result.claims} neue Aussagen`,
        result.moved && `${result.moved} umsortiert`,
      ].filter(Boolean);
      notify(parts.length ? `Gliederung überarbeitet: ${parts.join(", ")}.` : mode === "tidy" ? "Fertig – es gab nichts zusammenzuführen." : "Fertig – feiner ließ sich das nicht gliedern.");
      setWish("");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Die Überarbeitung ist fehlgeschlagen.");
    } finally { setBusy(null); }
  }

  const button = (
      <button type="button" disabled={!!busy} aria-expanded={open} aria-busy={!!busy} title={busy ? (busy === "tidy" ? "Führe zusammen …" : busy === "review" ? "Kontrollgang läuft …" : "Gliedere genauer …") : whole ? "Gliederung der ganzen Folge überarbeiten" : undefined} onClick={() => setOpen(!open)} className={grouped ? `${GROUP_BTN} ${open ? "bg-surface-2 text-ink" : "text-ink-2"}` : "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-surface px-3 text-xs font-medium text-ink-2 hover:border-ink-3 hover:text-ink disabled:opacity-60"}>
        {busy ? <RefreshCw size={12} className="animate-spin" /> : <Sparkles size={12} />}
        {whole && !short ? "Gliederung der Folge überarbeiten" : "Gliederung überarbeiten"}
        {grouped && <ChevronDown size={12} className={open ? "rotate-180" : ""} />}
      </button>
  );
  const panel = open && (
    <div className={grouped ? "mt-2 rounded-xl border border-line bg-surface-2/50 p-2.5" : ""}>
        <div className={`${grouped ? "" : "mt-2 "}flex flex-wrap gap-1.5`} role="radiogroup" aria-label="Wie überarbeiten?">
          {([["finer", "Genauer gliedern", "Feinere Unterthemen, übergangene Einzelheiten nachtragen"], ["tidy", "Zusammenführen", "Was dasselbe Thema ist, zusammenlegen; nur echte Themensprünge bleiben getrennt"], ...(whole ? [["review", "Kontrollgang", "Wie der automatische Kontrolldurchgang, nur sofort: umhängen, Dubletten, Übergangenes, Zusammengehöriges"]] as const : [])] as const).map(([m, label, hint]) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} title={hint} onClick={() => setMode(m)} className={`rounded-full border px-3 py-1 text-xs font-medium ${mode === m ? "border-ink bg-ink text-bg" : "border-line bg-surface text-ink-2 hover:text-ink"}`}>
              {label}
            </button>
          ))}
        </div>
      {mode === "review" && (
        <form className="mt-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
          <button type="submit" className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-bg">Kontrollgang starten</button>
        </form>
      )}
      {mode !== "review" && (
        <form className="mt-2 flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); void run(); }}>
          <input
            autoFocus
            value={wish}
            onChange={(e) => setWish(e.target.value)}
            aria-label="Was soll genauer werden?"
            placeholder={mode === "tidy" ? "Was zusammen? (optional) z. B. „alles zu Whoop in ein Thema“" : "Was genauer? (optional) z. B. „Jensen Huang als eigenes Thema“"}
            className="min-w-0 flex-1 rounded-xl border border-line bg-bg px-3 py-2 text-[13px] outline-none focus:border-accent"
          />
          <button type="submit" className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-bg">Los</button>
        </form>
      )}
      <p className="mt-1 text-xs text-ink-3">{mode === "review" ? `${unreviewed >= 30 ? `Kontrolliert die noch nicht geprüften ${Math.round(unreviewed / 60) || 1} Minuten` : "Alles ist schon kontrolliert, deshalb geht er das ganze Gespräch noch einmal durch"}, über den API-Key etwa ${cents} Cent.` : mode === "tidy" ? "Geht die Gliederung einmal durch, über den API-Key etwa 5 Cent." : whole ? `Geht das ganze Gespräch noch einmal durch, über den API-Key etwa ${cents} Cent.` : "Geht das Gespräch zu diesem Bereich noch einmal durch."}</p>
    </div>
  );
  return { button, panel };
}

/** Bedienleiste eines Themas: Gliederung überarbeiten und Thema prüfen nebeneinander, das Auswahlfeld darunter. */
function useTopicActions({ s, topicId, aspectId, members, subject, through }: { s: Snapshot; topicId: string; aspectId?: string; members: Claim[]; subject?: ConversationSubject; through?: number }) {
  const detail = useDetailControl({ s, through, grouped: true, ...(aspectId ? { aspectId } : { topicId }) });
  const bar = <ActionGroup>
    {detail.button}
    <TopicCheck s={s} topicId={topicId} subject={subject} members={members} through={through} grouped />
  </ActionGroup>;
  return { bar, panel: detail.panel };
}

function TopicActions(p: { s: Snapshot; topicId: string; members: Claim[] }) {
  const { bar, panel } = useTopicActions(p);
  return <div className="mb-3"><div className="flex justify-end">{bar}</div>{panel}</div>;
}

function ConversationTopicFromClaims({ s, members }: { s: Snapshot; members: Claim[] }) {
  const first = members[0];
  const topic = conversationTopic(s, { ownerId: first.aspectId, researchGroup: first.researchGroup! }, members);
  return topic && <ConversationTopicCard s={s} card={topic} />;
}

function ClaimRows({ s, members, centralId, keyIds, through }: { s: Snapshot; members: Claim[]; centralId?: string | null; keyIds?: string[]; through?: number }) {
  const sid = useSessionId();
  const notify = useStore(x => x.notify);
  const row = (member: Claim) => (
          <li key={member.id} data-claim-id={member.id} className="relative py-2 pl-4">
            <span aria-hidden="true" className="absolute -left-[5px] top-4 size-2 rounded-full ring-2 ring-surface" style={{ background: verdictColor(member.verdict) }} />
            <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-ink-3">
              {centralId === member.id && <strong className="text-ink">Kernaussage</strong>}
              {keyIds?.includes(member.id) && <span className="rounded-full border border-accent/40 px-2 py-0.5 font-medium text-accent">Trägt die These</span>}
              <VerdictBadge v={member.verdict} /><TimeButton t={member.start} />
              <Relevance value={member.checkworthiness} showLabel={false} />
              {s.session.source !== "demo" && member.verdict !== "pending" && member.verdict !== "not_checkable" && (
                <button type="button" className="ml-auto rounded-full border border-line px-2 py-0.5 text-ink-2 hover:border-accent" onClick={() => void requestCheck(sid, member.id, notify, { openOnly: isOpenClaim(member), through })}>
                  {member.verdict === "unchecked" ? "Einzeln prüfen" : "Erneut prüfen"}
                </button>
              )}
            </div>
            <Link href={paths.claim(sid, member.id)} className="block text-sm leading-relaxed hover:underline">{member.text}</Link>
            {member.quote && <blockquote className="my-1 text-xs text-ink-2">„{member.quote}“</blockquote>}
            {findingOf(member) && <p className="text-xs text-ink-2">{findingOf(member)}</p>}
            {member.sources[0] && <a className="text-xs text-accent underline" href={member.sources[0].url} target="_blank" rel="noreferrer">{member.sources[0].title}</a>}
          </li>
  );
  const list = "ml-1 border-l-2 border-accent/35";
  const side = members.filter(m => m.aside);
  return (
    <>
      <ul className={list}>{members.filter(m => !m.aside).map(row)}</ul>
      <Aside count={side.length}><ul className={list}>{side.map(row)}</ul></Aside>
    </>
  );
}

const SUPPORT: Record<Support, { label: string; color: string }> = {
  strong: { label: "Gut gestützt", color: "var(--ok)" },
  partial: { label: "Teilweise gestützt", color: "var(--warn)" },
  weak: { label: "Kaum gestützt", color: "var(--unsup)" },
  contradicted: { label: "Widerlegt", color: "var(--bad)" },
  open: { label: "Noch offen", color: "var(--ink-3)" },
};

const SUPPORT_LEVEL: Record<Support, number> = { open: 0, contradicted: 1, weak: 2, partial: 3, strong: 4 };

/** Wie gut die Fakten die These tragen, als Skala mit vier Stufen. */
function SupportMeter({ v }: { v: Support }) {
  const { label, color } = SUPPORT[v];
  const level = SUPPORT_LEVEL[v];
  return <span className="flex items-center gap-2" title={`Tragen die Fakten die These? ${label}`}>
    <span className="flex w-28 shrink-0 gap-[2px]" aria-hidden>
      {[1, 2, 3, 4].map(i => <span key={i} className="h-2 flex-1 first:rounded-l-full last:rounded-r-full" style={{ background: i <= level ? color : "var(--line)" }} />)}
    </span>
    <span className="inline-block min-w-[8.5rem] font-semibold" style={{ color }}>{label}</span>
  </span>;
}

/** Ein Satz dazu, ob die genannten Fakten stimmen, live aus den Urteilen. */
function factsLine(members: Claim[]) {
  const st = stats(members.map(c => c.verdict));
  const checked = st.ok + st.warn + st.bad + st.unsup;
  const rest = members.length - checked;
  const tail = rest ? `, ${rest} noch nicht geprüft` : "";
  if (!checked) return "Noch nichts geprüft.";
  if (st.bad) return `${st.bad} von ${checked} geprüften Fakten ${st.bad === 1 ? "ist" : "sind"} falsch${tail}.`;
  if (st.warn) return `${st.warn} von ${checked} geprüften Fakten nur teilweise richtig oder irreführend${tail}.`;
  if (st.unsup) return `${st.ok} von ${checked} geprüften Fakten stimmen, ${st.unsup} unbelegt${tail}.`;
  return `Alle ${checked} geprüften Fakten stimmen${tail}.`;
}

/** Laufende Einordnung des Gesprächsthemas: These des Beitrags, stimmen die Fakten, tragen sie die These? */
function Assessment({ s, card, through }: { s: Snapshot; card: ConversationTopic; through?: number }) {
  const notify = useStore(x => x.notify);
  const [busy, setBusy] = useState(false);
  const stored = assessmentOf(s, card);
  // Im Mitlauf nichts vorwegnehmen, was erst später im Gespräch fällt.
  const a = stored && stored.through <= (through ?? Infinity) + 1 ? stored : undefined;
  const members = assessedMembers(card.members);
  const stale = !!a && assessmentStale(a, members);
  const keyClaims = a ? a.keyClaimIds.map(id => s.claims.find(c => c.id === id)).filter((c): c is Claim => !!c) : [];
  const brokenKey = keyClaims.filter(c => c.verdict === "false" || c.verdict === "misleading");
  const canRun = s.session.source !== "demo" && members.length >= 2;
  const sch = useSchedule(s.session.id, canRun)?.assess;
  const key = subjectKey(card);
  // Nächste automatische Einordnung: gesammelt (15 s), je Thema höchstens alle drei Minuten.
  let ring: { running: boolean; from?: number; at?: number } | null = null;
  if (sch && canRun) {
    if (sch.running === key) ring = { running: true };
    else if (assessmentStale(a, members) && !members.some(c => c.verdict === "pending") && !(s.session.throttle === "on" && s.session.status === "running" && a)) {
      const last = sch.last[key];
      const gapAt = last !== undefined ? last + sch.gap : 0;
      const at = Math.max(sch.timerAt ?? 0, gapAt);
      if (at) ring = { running: false, from: gapAt >= (sch.timerAt ?? 0) && last !== undefined ? last : sch.timerFrom ?? at - sch.delay, at };
    }
  }

  async function run() {
    setBusy(true);
    try {
      const response = await fetch(`/api/sessions/${s.session.id}/assessment`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: { ownerId: card.ownerId, researchGroup: card.researchGroup }, through: Number.isFinite(through) ? through : undefined }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Die Einordnung ist fehlgeschlagen.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Die Einordnung ist fehlgeschlagen.");
    } finally { setBusy(false); pollSchedule(s.session.id); }
  }

  return <section className="flow-root min-w-0 rounded-xl border border-accent/30 bg-surface-2/50 px-3 py-2" aria-label="Einordnung des Beitrags">
    {canRun && <span className="float-right ml-2 flex items-center gap-2">
      {ring && <RefreshRing what={a?.kind === "report" ? "Die Kernaussage" : "Die These"} running={ring.running || busy} from={ring.from} at={ring.at} onRefresh={run} />}
      {!ring && <button type="button" disabled={busy} aria-busy={busy} onClick={() => void run()} className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] text-ink-2 hover:border-accent hover:text-accent disabled:opacity-60">
        <RefreshCw size={11} className={busy ? "animate-spin" : ""} />{a ? "Neu einordnen" : "Jetzt einordnen"}
      </button>}
    </span>}
    {a ? <>
      <Clamp lines={3} className="text-sm font-medium leading-snug text-pretty"><h3 className="mr-1.5 inline text-xs font-semibold text-ink-2">{a?.kind === "report" ? "Kernaussage der Meldung" : "These des Beitrags"}{a?.who ? <span className="font-normal text-ink-3"> · {a.who}</span> : null}{a ? ":" : ""}</h3>{a.thesis}</Clamp>
      <div className="clear-both mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1" title={factsLine(members)}>
          <span className="text-ink-3">Fakten</span>
          <VerdictBar st={stats(members.map(c => c.verdict))} className="!h-2 !w-28 shrink-0" />
          <StatCounts fixed st={stats(members.map(c => c.verdict))} className="!flex-nowrap" />
        </span>
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span className="text-ink-3">These</span>
          <SupportMeter v={a.support} />
        </span>
      </div>
      {brokenKey.map(c => <p key={c.id} className="mt-1 text-xs" style={{ color: verdictColor(c.verdict) }}>Tragender Fakt {VERDICT_LABEL[c.verdict].toLowerCase()}: {findingOf(c) || c.text}</p>)}
      {a.supportNote && <p className="mt-1 text-xs text-ink-2">{a.supportNote}</p>}
      {(!!a.points?.length || a.thesisNote) && <details className="mt-1 text-xs text-ink-2">
        <summary className="cursor-pointer text-ink-3 hover:text-ink">Argumentationslinie</summary>
        {!!a.points?.length && <ol className="mt-1 list-decimal space-y-0.5 pl-5 marker:text-ink-3">{a.points.map((x, i) => <li key={i}>{x}</li>)}</ol>}
        {a.thesisNote && <p className="mt-1">{a.thesisNote}</p>}
      </details>}
      {stale && !ring && s.session.status !== "running" && <p className="mt-1 text-[11px] text-ink-3">Seitdem gibt es neue Aussagen oder Prüfergebnisse.</p>}
    </> : <p className="text-xs text-ink-3"><h3 className="mr-1.5 inline text-xs font-semibold text-ink-2">These des Beitrags:</h3> {busy ? "Die Einordnung wird geschrieben …" : members.length < 2 ? "Die Einordnung erscheint, sobald mindestens zwei Aussagen zum Thema erfasst sind." : s.session.status === "running" ? "Die Einordnung wird gleich geschrieben." : "Noch keine Einordnung – „Jetzt einordnen“ schreibt sie."}</p>}
  </section>;
}

/** Wann das nächste Gliederungsfenster das aktuelle Thema fortschreibt. */
function OutlineRing({ s }: { s: Snapshot }) {
  const live = s.session.status === "running" && s.session.source !== "demo";
  const sch = useSchedule(s.session.id, live)?.outline;
  if (!sch) return null;
  return <RefreshRing what="Das aktuelle Thema" running={sch.running} from={sch.from} at={sch.at} onRefresh={async () => {
    const res = await fetch(`/api/sessions/${s.session.id}/schedule`, { method: "POST" });
    const p = await res.json().catch(() => ({}));
    pollSchedule(s.session.id);
    if (!res.ok) throw new Error(p.error || "Die Gliederung ließ sich nicht anstoßen.");
  }} />;
}

/**
 * Text auf wenige Zeilen begrenzt, damit Karten nicht mit jedem Update wachsen und schrumpfen.
 * Ein Klick klappt den ganzen Text auf und wieder zu.
 */
function Clamp({ lines, className = "", children }: { lines: number; className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setOver(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [children, open]);
  return <div
    ref={ref}
    className={`${className} ${over || open ? "cursor-pointer" : ""}`}
    style={open ? undefined : { display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: lines, overflow: "hidden" }}
    title={over && !open ? "Klicken für den ganzen Text" : undefined}
    onClick={() => (over || open) && setOpen(!open)}
  >{children}</div>;
}

const tickerAnchor = (card: ConversationTopic) => "ticker-" + encodeURIComponent(subjectKey(card));

function ConversationTopicCard({ s, card, through, pinned = false }: { s: Snapshot; card: ConversationTopic; through?: number; pinned?: boolean }) {
  // Gezählt wird das Wesentliche; geprüftes Beiwerk zählt mit.
  const main = card.members.filter(c => !c.aside || hasResult(c));
  const done = main.filter(hasResult).length;
  const pending = main.filter(c => c.verdict === "pending").length;
  const link = card.researchGroup ? paths.aspect(s.session.id, card.ownerId) : paths.topic(s.session.id, card.topicId);
  const { bar, panel } = useTopicActions({ s, topicId: card.topicId, aspectId: card.researchGroup ? card.ownerId : undefined, members: card.members, subject: card, through });
  return <article id={tickerAnchor(card)} className="scroll-mt-[calc(var(--hdr,110px)+180px)] rounded-xl border border-line bg-surface">
    <div className={pinned ? "@container sticky top-[var(--hdr,110px)] z-20 max-h-[45dvh] overflow-y-auto rounded-t-xl border-b border-line bg-surface px-4 py-3 shadow-sm" : "@container border-b border-line px-4 py-3"}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          {pinned && <p className="flex items-center gap-2 text-xs text-ink-3">Aktuell im Gespräch <OutlineRing s={s} /></p>}
          <Link href={link} className="text-base font-semibold hover:underline">{card.title}</Link>
        </div>
        <div className="flex flex-col items-end gap-1">
          {bar}
          <span className="text-[11px] text-ink-3 tabular-nums" title={`${done} von ${main.length} Aussagen geprüft, ${pending} in Prüfung, ${main.filter(isOpenClaim).length} offen`}>{done}/{main.length} geprüft · {pending} in Prüfung · {main.filter(isOpenClaim).length} offen</span>
        </div>
      </div>
      {panel}
      <div className="mt-2 grid items-start gap-x-4 gap-y-2 @min-[760px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div>
          <h3 className="text-xs font-semibold text-ink-2">Kontext aus dem Gespräch</h3>
          <Clamp lines={pinned ? 3 : 4} className="text-sm leading-snug text-ink-2">{card.context || "Für diesen Gesprächsgegenstand liegt noch keine Beschreibung vor."}</Clamp>
        </div>
        <Assessment s={s} card={card} through={through} />
      </div>
    </div>
    <div className="p-4"><ClaimRows s={s} members={card.members} centralId={card.central?.id} keyIds={assessmentOf(s, card)?.keyClaimIds} through={through} /></div>
  </article>;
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
        <SpeakerTag s={s} id={c.speakerId} segmentId={c.segmentId} />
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

/** Einwand oder Gegenquelle des Nutzers; die nächste Prüfung berücksichtigt ihn. */
function ObjectionBox({ s, c }: { s: Snapshot; c: Claim }) {
  const notify = useStore((x) => x.notify);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(c.userNote ?? "");
  const busy = c.verdict === "pending";
  if (!open) {
    return (
      <div className="mt-6 text-[13px]">
        {c.userNote && (
          <p className="mb-2 rounded-xl border border-line bg-surface-2/60 px-3 py-2 text-ink-2">
            <span className="font-medium text-ink">Dein Einwand:</span> {c.userNote}
          </p>
        )}
        <button type="button" onClick={() => setOpen(true)} className="text-ink-3 underline hover:text-accent">
          {c.userNote ? "Einwand ändern" : "Anderer Meinung? Einwand oder Quelle einreichen"}
        </button>
      </div>
    );
  }
  return (
    <div className="mt-6 space-y-2">
      <label className="block text-[13px] font-medium" htmlFor={`objection-${c.id}`}>Dein Einwand oder deine Quelle</label>
      <textarea
        id={`objection-${c.id}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder="z. B. „Die Zahl stammt aus dem Bericht 2024, siehe https://…“"
        className="w-full rounded-xl border border-line bg-bg px-3.5 py-2.5 text-[13px] outline-none focus:border-accent"
      />
      <p className="text-xs text-ink-3">Die Prüfung läuft danach neu und berücksichtigt deinen Hinweis. Der bisherige Befund bleibt erhalten, falls sie fehlschlägt.</p>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => {
            void requestCheck(s.session.id, c.id, notify, { note: text });
            setOpen(false);
          }}
          className="rounded-full bg-ink px-3.5 py-1.5 text-[13px] font-medium text-bg disabled:opacity-40"
        >
          Mit Einwand erneut prüfen
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-full px-3 py-1.5 text-[13px] text-ink-3 hover:text-ink">
          Abbrechen
        </button>
      </div>
    </div>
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
            {c.byUser && <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-ink-3">Von dir markiert</span>}
            {c.aside && <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-ink-3">Beiwerk</span>}
          </div>
          {c.verdict === "pending" && c.finding && (
            <p className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-pending/10 px-2.5 py-1 text-xs text-ink-2">
              <RefreshCw size={12} className="animate-spin" /> Wird aktualisiert – darunter steht der bisherige Befund.
            </p>
          )}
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
              <SpeakerTag s={s} id={c.speakerId} segmentId={c.segmentId} />
              <TimeButton t={c.start} />
            </figcaption>
          </figure>

          <section className="mt-6">
            <h2 className="mb-2 text-[13px] font-semibold text-ink-2">Begründung</h2>
            <p className="max-w-3xl text-[15px] leading-relaxed">
              {c.reasoning ||
                (c.verdict === "pending" ? "Die Prüfung läuft – Claude recherchiert gerade …" : c.verdict === "unchecked" ? "Diese Aussage wurde noch nicht geprüft." : "–")}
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

          {s.session.source !== "demo" && c.verdict !== "not_checkable" && <ObjectionBox s={s} c={c} />}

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
                <SpeakerTag s={s} id={x.speakerId} segmentId={x.id} />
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

function TickerFilter() {
  const essential = useStore((x) => x.essentialFactsOnly);
  const setEssential = useStore((x) => x.setEssentialFactsOnly);
  return (
    <div className="flex items-center text-[11px] text-ink-3">
      <div className="flex h-7 items-center rounded-full border border-line bg-surface p-0.5" role="radiogroup" aria-label="Aussagen im Ticker anzeigen">
        {([false, true] as const).map((value) => (
          <button
            key={String(value)}
            type="button"
            role="radio"
            aria-checked={essential === value}
            onClick={() => setEssential(value)}
            title={value ? "Nur zeigen, was in diesem Gespräch etwas trägt" : "Alle erkannten Aussagen anzeigen, Beiwerk eingeklappt"}
            className={`h-full whitespace-nowrap rounded-full px-2.5 font-medium transition ${essential === value ? "bg-surface-2 text-ink shadow-sm" : "text-ink-3 hover:text-ink"}`}
          >
            {value ? "Wesentliche" : "Alle Aussagen"}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Leiste über der Faktansicht: Schließen (zurück zum Ausgangspunkt),
 * vor/zurück über alle Aussagen der Folge (respektiert den Filter) und eine Liste zum Springen.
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
    if (m[1] === "t") return s.topics.find((t) => t.id === m[2])?.title ?? "Themenbereich";
    return s.aspects.find((a) => a.id === m[2])?.title ?? "Unterthema";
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
          <button disabled={!prev} onClick={() => prev && go(paths.claim(sid, prev.id), "prev")} className={btn} title={prev ? `Vorherige Aussage: ${prev.text} (←)` : undefined}>
            <ChevronLeft size={16} />
            <span className="hidden md:inline">Vorheriger</span>
          </button>
          <button onClick={() => setOpen(!open)} aria-expanded={open} className={`${btn} tabular-nums`} title="Alle Aussagen anzeigen">
            <List size={14} />
            {i + 1} / {ids.length}
            {seq.filtered && <span className="hidden text-ink-3 sm:inline">· gefiltert</span>}
            <ChevronDown size={14} />
          </button>
          <button disabled={!next} onClick={() => next && go(paths.claim(sid, next.id), "next")} className={btn} title={next ? `Nächste Aussage: ${next.text} (→)` : undefined}>
            <span className="hidden md:inline">Nächster</span>
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
      {open && (
        <div ref={listRef} className="absolute top-full right-0 left-0 z-30 mt-2 max-h-[60vh] overflow-auto rounded-2xl border border-line bg-surface p-2 shadow-2xl scrollbar-thin sm:left-auto sm:w-[30rem]">
          <div className="px-2 pt-1 pb-2 text-[11px] text-ink-3">
            {seq.filtered ? "Aussagen im aktuellen Filter" : "Alle Aussagen der Folge"} · {topic?.title} › {aspect?.title}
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
  const noun = { topic: "Thema", aspect: "Unterthema", claim: "Aussage" }[sib.kind];
  const cell = "group flex min-w-0 flex-1 flex-col rounded-xl border border-line bg-surface px-4 py-3 hover:border-ink-3/50";
  return (
    <nav className="mt-8 flex items-stretch gap-3" aria-label={`Weitere ${noun}`}>
      {prev ? (
        <Link href={href(prev)} dir="prev" className={cell}>
          <span className="flex items-center gap-1 text-[11px] text-ink-3"><ChevronLeft size={12} /> {sib.kind === "claim" ? "Vorige" : "Voriges"} {noun}</span>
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
          <span className="flex items-center gap-1 text-[11px] text-ink-3">{sib.kind === "claim" ? "Nächste" : "Nächstes"} {noun} <ChevronRight size={12} /></span>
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

/** Both tickers use the same heard subjects, visible rows and check targets. */
function ConversationTicker({ s, playback = false }: { s: Snapshot; playback?: boolean }) {
  const [limit, setLimit] = useState(8);
  const time = useStore(x => x.playbackTime);
  const filter = useStore(x => x.filter);
  const sort = useStore(x => x.sort);
  const essential = useStore(x => x.essentialFactsOnly);
  const notify = useStore(x => x.notify);
  const { current, history } = tickerAt(s, filter, essential, sort, playback ? time : Infinity);
  const wholeDetail = useDetailControl({ s, short: true });
  const allCards = [...(current ? [current] : []), ...history];
  const jumpTo = (key: string) => {
    setLimit(history.length);
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(key)?.scrollIntoView({ behavior: "smooth", block: "start" })));
  };
  const lastText = !playback && [s.segments.at(-1)?.text, s.interim?.text].filter(Boolean).join(" ");
  return <section className="mb-6 space-y-3" aria-label={playback ? "Live-Ticker zur Wiedergabe" : "Live-Ticker"}>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {/* Die Ansicht heißt schon „Live“; sichtbar nur mit der Wiedergabezeit. */}
      <h2 className={playback ? "text-sm font-semibold tabular-nums" : "sr-only"}>{playback ? `Live-Ticker · ${fmtTime(time)}` : "Live-Ticker"}</h2>
      <TickerFilter />
      {!playback && wholeDetail.button}
      <select disabled={!allCards.length} aria-label="Zu Thema im Ticker springen" value="" onChange={event => jumpTo(event.target.value)} className="h-7 w-40 rounded-full border border-line bg-surface px-2.5 text-xs font-medium text-ink-2 disabled:opacity-40">
        <option value="">Springen zu …</option>
        {allCards.map((card, i) => <option key={tickerAnchor(card)} value={tickerAnchor(card)}>{i === 0 && current ? `Aktuelles Thema: ${card.title}` : card.title}</option>)}
      </select>
      {s.session.source !== "demo" && <span className="ml-auto flex items-center gap-2 text-[11px] text-ink-3">
        <span title="Was automatisch geprüft wird">Prüfen</span> <CheckLevelPicker compact onSaved={notify} throttledSessionId={s.session.throttle === "on" ? s.session.id : undefined} />
      </span>}
    </div>
    {!playback && wholeDetail.panel}
    {current && <ConversationTopicCard key={subjectKey(current)} s={s} card={current} through={playback ? time : undefined} pinned />}
    {history.slice(0, limit).map(card => <ConversationTopicCard key={subjectKey(card)} s={s} card={card} through={playback ? time : undefined} />)}
    {history.length > limit && <button className="text-sm text-accent" onClick={() => setLimit(n => n + 8)}>Weitere Einträge anzeigen</button>}
    {!current && !history.length && <Empty text="Sobald zu dieser Stelle Themen oder Aussagen vorliegen, erscheinen sie hier." />}
    {lastText && <blockquote className="text-sm italic text-ink-3">„{lastText.slice(-220)}“</blockquote>}
    {!playback && <TopicTimeline s={s} currentId={current?.topicId} />}
  </section>;
}

/**
 * Bisherige Themen der Folge in zeitlicher Reihenfolge: wann darüber gesprochen wurde
 * (erste bis letzte Aussage), wie viele Aussagen dazu fielen und wie sie ausgingen.
 */
function TopicTimeline({ s, currentId }: { s: Snapshot; currentId?: string }) {
  const sid = useSessionId();
  const listRef = useRef<HTMLOListElement>(null);
  const rows = topicsSorted(s)
    .map((t) => {
      const claims = claimsOfTopic(s, t.id);
      const starts = claims.map((c) => c.start);
      return { t, claims, from: starts.length ? Math.min(...starts) : Infinity, to: starts.length ? Math.max(...starts) : Infinity };
    })
    .sort((a, b) => a.from - b.from || a.t.position - b.t.position);
  // Neuestes Thema im Blick behalten
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [rows.length]);
  if (rows.length < 2) return null;
  return (
    <div className="mt-4 border-t border-line pt-3">
      <div className="mb-1 flex items-baseline justify-between text-[11px] text-ink-3">
        <span className="font-semibold tracking-wider uppercase">Themenbereiche der Folge</span>
        <span>Zeitpunkt in der Folge</span>
      </div>
      <ol ref={listRef} className="max-h-72 overflow-y-auto pr-1">
        {rows.map(({ t, claims, from, to }, i) => {
          const current = t.id === currentId;
          const st = stats(claims.map((c) => c.verdict));
          const when = !Number.isFinite(from) ? "noch ohne Aussagen" : to - from >= 30 ? `${fmtTime(from)}–${fmtTime(to)}` : `ab ${fmtTime(from)}`;
          return (
            <li key={t.id} className="relative pl-5">
              {i < rows.length - 1 && <span className="absolute top-4 bottom-0 left-[5px] w-px bg-line" />}
              <span className={`absolute top-[11px] left-0 size-[11px] rounded-full border-2 ${current ? "border-bad bg-bad" : "border-ink-3/50 bg-surface"}`} />
              <Link href={paths.topic(sid, t.id)} className="block rounded-lg px-2 py-1.5 hover:bg-line/40">
                <span className="flex items-baseline gap-2">
                  <span className={`min-w-0 flex-1 truncate text-[13px] ${current ? "font-semibold text-ink" : "text-ink-2"}`}>{t.title}</span>
                  {current && <span className="shrink-0 text-[11px] font-medium text-bad">jetzt</span>}
                </span>
                <span className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-3 tabular-nums">
                  <span>{when}</span>
                  {claims.length > 0 && <span>· {claims.length} {claims.length === 1 ? "Aussage" : "Aussagen"}</span>}
                  <StatCounts st={st} className="ml-auto text-[11px]" />
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
