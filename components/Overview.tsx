"use client";
import { ArrowUpRight, ChevronDown, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import type { Claim, OverviewItem, Snapshot } from "@/lib/types";
import { bucket, findingOf, fmtTime, overviewDrift, isProblemVerdict, severity, stats, VERDICT_LABEL } from "@/lib/tree";
import { paths } from "@/lib/nav";
import { useStore } from "@/lib/store";
import { DetailControl, Link, TimeButton } from "./Levels";
import { RefreshRing } from "./RefreshRing";
import { VerdictBadge, VerdictBar } from "./Verdict";

/** Folgen, bei denen das automatische Schreiben schon einmal angestoßen wurde (kein Dauerversuch nach Fehlern). */
const autoStarted = new Set<string>();

async function writeOverview(id: string) {
  const busy = useStore.getState().writingOverview;
  if (busy.includes(id)) return;
  useStore.setState({ writingOverview: [...busy, id] });
  try {
    const response = await fetch(`/api/sessions/${id}/overview`, { method: "POST" });
    if (!response.ok) throw new Error((await response.json()).error);
  } catch (error) {
    useStore.getState().notify(error instanceof Error && error.message ? error.message : "Die Übersicht konnte nicht geschrieben werden.");
  } finally {
    useStore.setState({ writingOverview: useStore.getState().writingOverview.filter((x) => x !== id) });
  }
}

const problem = (c: Claim) => isProblemVerdict(c.verdict);
const bySeverity = (a: Claim, b: Claim) => severity(b.verdict) - severity(a.verdict) || a.start - b.start;

export function Overview({ s }: { s: Snapshot }) {
  const { id, source, status, summary, title, overview } = s.session;
  const writing = useStore((x) => x.writingOverview.includes(id));
  const ready = source !== "demo" && s.claims.length >= 3;
  const running = status === "running";
  const drift = overviewDrift(s);

  // Beim ersten Öffnen gleich schreiben; danach hält der Server sie mit dem Gespräch mit.
  useEffect(() => {
    if (!ready || overview || autoStarted.has(id)) return;
    autoStarted.add(id);
    void writeOverview(id);
  }, [ready, overview, id]);

  const changed = [
    drift.claims && (drift.claims === 1 ? "1 neue Aussage" : `${drift.claims} neue Aussagen`),
    drift.results && (drift.results === 1 ? "1 neues Prüfergebnis" : `${drift.results} neue Prüfergebnisse`),
  ].filter(Boolean);
  const problems = s.claims.filter(problem).sort(bySeverity);

  return (
    <article className="mx-auto max-w-3xl">
      <header className="mb-8">
        <div className="eyebrow mb-1">
          Übersicht{overview?.shape && <> · <span>{overview.shape}</span></>}
        </div>
        <h1 className="text-[24px] leading-tight font-bold tracking-[-0.01em] text-balance sm:text-[28px]">{title}</h1>
        {(overview?.lead || summary) && <div className="unfold-enter"><div><p className="mt-3 text-[16px] leading-relaxed">{overview?.lead || summary}</p></div></div>}
        {source !== "demo" && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3" aria-live="polite">
            {writing ? (
              <span className="inline-flex items-center gap-1.5"><Loader2 size={13} className="spin" /> Übersicht wird geschrieben, das dauert etwa eine halbe Minute …</span>
            ) : !ready ? (
              <span>Sobald die ersten Aussagen gefallen sind, entsteht hier die Übersicht.</span>
            ) : (
              <>
                {overview && <span>Stand: bis {fmtTime(overview.through)}{running && (s.session.throttle === "on" || s.session.mode === "complete" ? ", wird zum Abschluss automatisch fortgeschrieben" : ", wird nach mindestens zwölf neuen Gesprächsminuten beim nächsten Kontrollgang aktualisiert")}.</span>}
                {overview && running && s.session.throttle !== "on" && s.session.mode !== "complete" && (
                  // Gemessen in Gesprächszeit: nach zwölf neuen Minuten schreibt der nächste Kontrollgang sie fort
                  <RefreshRing what="Die Übersicht" running={writing} progress={(s.session.analyzedUntil - overview.through) / 720} remaining={Math.max(0, 720 - (s.session.analyzedUntil - overview.through))} onRefresh={() => writeOverview(id)} />
                )}
                {overview && changed.length > 0 && <span>Seitdem dazugekommen: {changed.join(", ")}.</span>}
                <button type="button" onClick={() => void writeOverview(id)} className="btn btn-sm text-ink-2">
                  <RefreshCw size={12} /> {overview ? "Jetzt aktualisieren" : "Übersicht schreiben"}
                </button>
              </>
            )}
          </div>
        )}
        <div className="mt-3"><DetailControl s={s} /></div>
      </header>

      <Balance claims={s.claims} />

      {overview && overview.sections.length > 1 && (
        <nav aria-label="Abschnitte" className="mb-8 flex flex-wrap gap-2">
          {overview.sections.map((x, i) => (
            <button key={i} type="button" onClick={() => document.getElementById(`ov-${i}`)?.scrollIntoView({ behavior: "smooth", block: "start" })} className="btn btn-sm text-ink-2">
              {x.title} <span className="text-ink-3">{x.items.filter((i) => i.kind === "take").length}</span>
            </button>
          ))}
        </nav>
      )}

      {overview?.sections.map((x, i) => (
        <section key={i} id={`ov-${i}`} className="mb-10 scroll-mt-[calc(var(--hdr,110px)+16px)]">
          <h2 className="px-1 text-[17px] leading-snug font-bold text-balance">{x.title}</h2>
          {x.note && <p className="mt-0.5 px-1 text-[13px] text-ink-2">{x.note}</p>}
          <ul className="card mt-3 divide-y divide-line overflow-hidden">
            {x.items.map((item, n) => <Item key={n} s={s} item={item} />)}
          </ul>
        </section>
      ))}

      {problems.length > 0 && (
        <section className="mb-10 rounded-[14px] bg-warn/8 p-4">
          <h2 className="mb-3 flex items-center gap-1.5 text-[15px] font-semibold">
            <TriangleAlert size={15} className="text-warn" /> Hier hakt es laut Prüfung
          </h2>
          <ul className="space-y-3">
            {problems.map((c) => (
              <li key={c.id}>
                <Link href={paths.claim(id, c.id)} className="group block">
                  <span className="flex items-start gap-2">
                    <VerdictBadge v={c.verdict} />
                    <span className="min-w-0 text-[13px] leading-relaxed group-hover:underline">{findingOf(c) || c.text}</span>
                  </span>
                  {findingOf(c) && <span className="mt-1 block text-xs leading-relaxed text-ink-3">Gesagt: {c.text}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}

/** Was die Prüfung insgesamt ergeben hat – immer aus dem aktuellen Stand der Fakten. */
function Balance({ claims }: { claims: Claim[] }) {
  if (!claims.length) return null;
  const st = stats(claims.map((c) => c.verdict));
  const misleading = claims.filter((c) => c.verdict === "misleading").length;
  const items: [number, string, string][] = [
    [st.ok, "stimmen", "var(--ok)"],
    [st.warn - misleading, "teilweise richtig", "var(--warn)"],
    [misleading, "irreführend", "var(--warn)"],
    [st.bad, "falsch", "var(--bad)"],
    [st.unsup, "unbelegt", "var(--unsup)"],
    [st.open, "offen", "var(--ink-3)"],
    [st.notCheckable, "nicht prüfbar", "var(--ink-3)"],
  ];
  return (
    <section aria-label="Ergebnis der Prüfung" className="card mb-8 p-4 sm:p-5">
      <h2 className="mb-3 text-[13px] font-semibold text-ink-2">Faktencheck: {claims.length} Aussagen</h2>
      <VerdictBar st={st} />
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
        {items.filter(([n]) => n > 0).map(([n, label, color]) => (
          <li key={label} className="flex items-baseline gap-1.5 text-[13px]">
            <span className="text-lg font-semibold tabular-nums" style={{ color }}>{n}</span>
            <span className="text-ink-2">{label}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Ein Take: wer, was konkret, die Originalstelle und was die Prüfung zu seinen Belegen sagt. */
function Item({ s, item }: { s: Snapshot; item: OverviewItem }) {
  const [open, setOpen] = useState(false);
  const refs = item.claimIds.flatMap((cid) => s.claims.find((c) => c.id === cid) ?? []).sort(bySeverity);
  const segment = item.segmentId ? s.segments.find((x) => x.id === item.segmentId) : undefined;
  const topic = item.topicId ? s.topics.find((t) => t.id === item.topicId) : undefined;
  const speaker = s.speakers.find((sp) => sp.name && item.who.includes(sp.name));
  const count = (b: string) => refs.filter((c) => bucket(c.verdict) === b && c.verdict !== "not_checkable").length;
  const tally = (
    [
      [count("bad"), "falsch", "var(--bad)"],
      [count("warn"), "mit Einschränkung", "var(--warn)"],
      [count("unsup"), "unbelegt", "var(--unsup)"],
      [count("ok"), "bestätigt", "var(--ok)"],
      [count("open"), "offen", "var(--ink-3)"],
    ] as const
  ).filter(([n]) => n > 0);
  const fact = item.kind === "fact";
  return (
    <li className={`px-4 py-3.5 ${fact ? "bg-surface-2/50" : ""}`}>
      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
        {fact ? (
          <span className="font-semibold text-ink-3">Hintergrund</span>
        ) : (
          <span className="font-semibold" style={{ color: speaker ? `var(--sp${speaker.color % 4})` : "var(--ink-2)" }}>{item.who}</span>
        )}
        {segment && <TimeButton t={segment.start} />}
        {topic && (
          <Link href={paths.topic(s.session.id, topic.id)} className="inline-flex items-center gap-0.5 text-ink-3 hover:text-accent">
            {topic.title} <ArrowUpRight size={11} />
          </Link>
        )}
      </div>
      <p className={`leading-relaxed ${fact ? "text-[14px] text-ink-2" : "text-[15px]"}`}>{item.text}</p>
      {item.quote && !fact && <p className="mt-1 text-xs leading-relaxed text-ink-3 italic">„{item.quote}“</p>}
      {refs.length > 0 && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-1.5 inline-flex flex-wrap items-center gap-x-2 text-xs text-ink-3 hover:text-ink">
          <span>Gestützt auf {refs.length === 1 ? "1 Aussage" : `${refs.length} Aussagen`}{tally.length > 0 && ":"}</span>
          {tally.map(([n, label, color]) => <span key={label} className="font-medium" style={{ color }}>{n} {label}</span>)}
          <ChevronDown size={13} className={`transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      )}
      {open && (
        <ul className="mt-2 space-y-1 border-l-2 border-line pl-3">
          {refs.map((c) => (
            <li key={c.id}>
              <Link href={paths.claim(s.session.id, c.id)} className="flex items-start gap-2 rounded-lg py-1 hover:underline" title={VERDICT_LABEL[c.verdict]}>
                <VerdictBadge v={c.verdict} />
                <span className="min-w-0 text-[13px] leading-snug text-ink-2">{findingOf(c) || c.text}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
