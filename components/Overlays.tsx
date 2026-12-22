"use client";
import { Activity as ActivityIcon, BookOpen, Check, ChevronRight, Ear, ExternalLink, ListTree, Loader2, Merge, Search, X } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { fmtTime, resolveSpeaker } from "@/lib/tree";
import { useStore } from "@/lib/store";
import { stageLabel } from "@/lib/analytics-labels";
import type { Activity } from "@/lib/pipeline";
import type { SessionUsage, UsageReport } from "@/lib/db";
import type { Snapshot } from "@/lib/types";
import type { Bucket, LimitsReport } from "@/lib/limits";

import { Disclosure } from "./ui/Disclosure";
import { QuotaRings, useStudio, VoiceBlobs } from "./Studio";
import { useVoicePreview } from "./VoiceSamples";
import { voiceSamples } from "@/lib/voice-samples";

type Tab = "activity" | "speakers" | "context";
const TAB_LABEL: Record<Tab, string> = { activity: "Aktivität & Verbrauch", context: "Kontext zur Folge", speakers: "Sprecher" };

/**
 * Kleines Fenster direkt am jeweiligen Knopf (wie ein Einstellungs-Popover). Muss in einem
 * `relative`-Container neben dem Knopf stehen. Nichts wird abgedunkelt oder blockiert; Esc, das X
 * oder ein Klick außerhalb klappt es zu.
 */
export function Overlays({ id, align = "right" }: { id: Tab; align?: "left" | "right" }) {
  const open = useStore((x) => x.overlay === id);
  const setOverlay = useStore((x) => x.setOverlay);
  const ref = useRef<HTMLElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = anchor.current?.parentElement?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(416, window.innerWidth - 32);
      const left = Math.max(16, Math.min(align === "right" ? rect.right - width : rect.left, window.innerWidth - width - 16));
      const top = Math.max(16, Math.min(rect.bottom + 8, window.innerHeight - 160));
      setPosition({ left, top, maxHeight: window.innerHeight - top - 16 });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, align]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // vor allen anderen Esc-Handlern (Ebene hoch, Transkript) abfangen
      e.stopImmediatePropagation();
      setOverlay(null);
      anchor.current?.parentElement?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    const onDown = (e: MouseEvent) => {
      // Klicks im Fenster oder auf den zugehörigen Knopf (gleicher Container) nicht abfangen
      if (ref.current?.contains(e.target as Node) || anchor.current?.parentElement?.contains(e.target as Node)) return;
      setOverlay(null);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open, setOverlay]);
  const positioned = position !== null;
  useEffect(() => {
    if (!open || !positioned) return;
    const trigger = anchor.current?.parentElement?.querySelector<HTMLButtonElement>("button");
    const panel = ref.current;
    panel?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    return () => {
      if (document.activeElement === document.body || panel?.contains(document.activeElement)) trigger?.focus({ preventScroll: true });
    };
  }, [open, positioned]);
  return <>
    <span ref={anchor} className="hidden" />
    {open && position && createPortal(
      <section
        ref={ref}
        role="dialog"
        aria-label={TAB_LABEL[id]}
        style={position}
        className="unfold-popover fixed z-50 w-[min(26rem,calc(100vw-2rem))] cursor-auto overflow-y-auto overscroll-contain rounded-[14px] bg-bg p-4 text-left text-ink shadow-[var(--shadow-pop)]"
      >
        <button onClick={() => setOverlay(null)} className="tool absolute top-2 right-2" title="Schließen (Esc)" aria-label={`${TAB_LABEL[id]} schließen`}>
          <X size={14} />
        </button>
        {id === "speakers" ? <SpeakersView /> : id === "context" ? <ContextView /> : <ActivityPanel />}
      </section>, document.body,
    )}
  </>;
}

// ---------------------------------------------------------------- Aktivität

function useActivity(ms: number) {
  const [a, setA] = useState<Activity | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/activity")
        .then((r) => r.json())
        .then((x) => alive && setA(x))
        .catch(() => {});
    load();
    const t = setInterval(load, ms);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [ms]);
  return a;
}

/** Kopfleisten-Knopf: zeigt auf einen Blick, ob zugehört, gegliedert oder recherchiert wird. */
export function ActivityButton() {
  const a = useActivity(3000);
  const setOverlay = useStore((x) => x.setOverlay);
  const open = useStore((x) => x.overlay === "activity");
  const subscription = a?.subscription;
  const active = subscription?.active.length ?? 0;
  const short = subscription?.windows.find((w) => w.kind === "five_hour");
  const waiting = a?.checks.filter((c) => c.runningFor === null).length ?? 0;
  const blocked = subscription?.windows.some((w) => w.status === "rejected");
  const near = subscription?.windows.some((w) => w.status === "allowed_warning" || (w.utilization ?? 0) >= 0.9);
  const percent = short?.utilization != null ? `${Math.round(short.utilization * 100)} %` : null;
  const state = !a ? "Abo-Status wird geladen" : blocked ? "Abo-Limit erreicht" : active > 0 ? `Abo aktiv · ${active} laufend` : "Abo ruht";
  const label = blocked ? "Abo-Limit erreicht" : percent ? `Abo · ${percent}` : "Aktivität";
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOverlay(open ? null : "activity")}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="tool relative inline-flex gap-1.5 px-2"
        title={["Aktivität & Verbrauch", state, percent && `${percent} im 5-Stunden-Fenster`, waiting > 0 && `${waiting} Prüfungen warten`].filter(Boolean).join(" · ")}
        aria-label={`Aktivität und Verbrauch öffnen · ${state}${percent ? ` · ${percent} im 5-Stunden-Fenster` : ""}`}
      >
        <span className="relative" aria-hidden="true">
          <ActivityIcon size={16} strokeWidth={1.75} className={blocked ? "text-bad" : near ? "text-pending" : active > 0 ? "text-accent" : "text-ink-3"} />
          {active > 0 && !blocked && <span className="quota-beat absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-accent" />}
        </span>
        <span className="whitespace-nowrap text-[11px] font-medium tabular-nums">
          {blocked ? <><span className="hidden sm:inline">{label}</span><span className="sm:hidden">Abo-Limit</span></> : label}
        </span>
      </button>
      <Overlays id="activity" />
    </div>
  );
}

function ActivityPanel() {
  const [view, setView] = useState<"activity" | "usage">("activity");
  const a = useActivity(1500);
  const pathname = usePathname();
  const snap = useStore((x) => x.snap);
  const sessionPath = snap ? `/session/${snap.session.id}` : null;
  const session = snap && snap.session.source !== "demo" && (pathname === sessionPath || pathname?.startsWith(`${sessionPath}/`)) ? snap : null;
  return <>
    <h2 className="pr-8 text-[17px] font-bold">Aktivität &amp; Verbrauch</h2>
    <div role="group" aria-label="Ansicht" className="seg seg-lg mt-3 flex [&>button]:min-w-0 [&>button]:flex-1">
      <button type="button" aria-pressed={view === "activity"} onClick={() => setView("activity")}>Aktivität &amp; Abo</button>
      <button type="button" aria-pressed={view === "usage"} onClick={() => setView("usage")}>
        Verbrauch{session && <span className="tabular-nums text-ink-3">{usd(session.session.costUsd)}</span>}
      </button>
    </div>
    {view === "activity"
      ? a ? <ActivityView a={a} session={session?.session} /> : <Loader2 aria-label="Aktivität wird geladen" size={16} className="mt-4 animate-spin text-ink-3" />
      : <UsageView snap={session} byStage={a?.subscription.byStage} />}
  </>;
}

const quotaDate = new Intl.DateTimeFormat("de-DE", { weekday: "short", hour: "2-digit", minute: "2-digit" });

function SubscriptionStatus({ subscription }: { subscription: Activity["subscription"] }) {
  const { active, windows } = subscription;
  const stages = new Map<string, number>();
  for (const stage of active) stages.set(stage, (stages.get(stage) ?? 0) + 1);
  const studio = useStudio();
  return (
    <section className="card mt-3 space-y-2.5 p-3 text-[13px]" aria-label="Claude-Abo">
      <div className="flex items-center gap-2 font-semibold">
        <ActivityIcon size={16} aria-hidden className={active.length ? "quota-beat text-accent" : "text-ink-3"} />
        {active.length ? `Claude-Abo · ${active.length} laufende ${active.length === 1 ? "Anfrage" : "Anfragen"}` : "Claude-Abo · keine laufende Anfrage"}
      </div>
      {stages.size > 0 && <p className="text-ink-2">{[...stages].map(([stage, count]) => count > 1 ? `${stageLabel(stage)} × ${count}` : stageLabel(stage)).join(" · ")}</p>}
      {studio ? <QuotaRings rings={(["five_hour", "seven_day"] as const).map((kind) => {
        const window = windows.find((entry) => entry.kind === kind);
        return {
          label: kind === "five_hour" ? "5 Stunden" : "Woche",
          percent: window?.utilization != null ? Math.round(window.utilization * 100) : null,
          blocked: window?.status === "rejected",
          note: window ? `Reset ${quotaDate.format(window.resetsAt)}` : undefined,
        };
      })} /> : (["five_hour", "seven_day"] as const).map((kind) => {
        const window = windows.find((entry) => entry.kind === kind);
        const label = kind === "five_hour" ? "5 Stunden" : "Woche";
        const percent = window?.utilization != null ? Math.round(window.utilization * 100) : null;
        const blocked = window?.status === "rejected";
        return <div key={kind}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-medium">{label}</span>
            <span className={blocked ? "text-bad" : "text-ink-2"}>{blocked ? "Limit erreicht" : percent !== null ? `${percent} % belegt` : "Kein aktueller Messwert"}</span>
          </div>
          {percent !== null && <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-fill" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, percent)} aria-valuetext={`${percent} % belegt`}>
            <div className={`quota-fill h-full rounded-full ${blocked ? "bg-bad" : percent >= 90 ? "bg-pending" : "bg-accent"}`} style={{ width: `${Math.min(100, percent)}%` }} />
          </div>}
          {window && <p className="mt-1 text-[11px] text-ink-3">Reset {quotaDate.format(window.resetsAt)} · Stand {quotaDate.format(window.observedAt)}</p>}
        </div>;
      })}
      <p className="text-[11px] text-ink-3">Auslastung des gesamten Claude-Abos.</p>
    </section>
  );
}

function ActivityView({ a, session }: { a: Activity; session?: Snapshot["session"] }) {
  const sessionId = session?.id;
  const aboReset = Math.max(0, ...a.subscription.windows.filter((w) => w.status === "rejected").map((w) => w.resetsAt));
  const sessions = [...a.sessions].sort((first, second) => Number(second.id === sessionId) - Number(first.id === sessionId));
  return (
    <>
      {session && !sessions.some((s) => s.id === sessionId) && (
        <section className="card mt-3 px-4 py-2.5 text-[13px]">
          <h3 className="truncate font-semibold">{session.title}</h3>
          <p className="mt-1 text-ink-2">{session.source === "live" ? "Gerade kommt kein Audio an. Die Gliederung ruht." : "Die Gliederung ruht."}</p>
        </section>
      )}
      {!session && a.subscription.active.length === 0 && a.sessions.length === 0 && a.checks.length === 0 && a.research.length === 0 && a.detailing.length === 0 && a.summarizing.length === 0 && (
        <p className="mt-3 card p-6 text-center text-sm text-ink-3">In der App läuft gerade keine Aufgabe.</p>
      )}

      {sessions.map((s) => {
        const checks = a.checks.filter((c) => c.sid === s.id);
        const paused = s.analyzingFor === null && !!s.pausedUntil;
        return (
          <section key={s.id} className="mt-3 card">
            <OLink href={`/session/${s.id}`} className="block truncate border-b border-line px-4 py-2.5 text-[13px] font-semibold hover:underline">
              {s.title}
            </OLink>
            <ul className="divide-y divide-line text-[13px]">
              {s.source === "live" && (
                <Row icon={<Ear size={15} />} on={s.listening} label="Zuhören">
                  {s.listening ? "Audio kommt an und wird transkribiert." : "Gerade kommt kein Audio an."}
                </Row>
              )}
              <Row icon={<ListTree size={15} />} on={s.analyzingFor !== null} paused={paused} label="Gliedern">
                {s.analyzingFor !== null
                  ? `Claude ordnet gerade Themen und Aussagen zu (seit ${s.analyzingFor} s).`
                  : paused
                    ? aboReset > 0 && /Claude-Abo/i.test(s.progress)
                      ? `Abo-Limit erreicht. Reset ${quotaDate.format(aboReset)}.`
                      : s.progress || "Die App versucht es erneut."
                    : s.waitingAudio > 0
                      ? s.following
                        ? `Ist dem Player bis ${fmtTime(s.gliedertBis ?? 0)} voraus. Der Rest der Folge (${fmtTime(s.waitingAudio)}) folgt beim Abspielen.`
                        : `Wartet auf genug neues Gespräch (${s.waitingAudio} s gesammelt).`
                      : "Alles Gesagte ist gegliedert."}
              </Row>
              <Row icon={<Search size={15} />} on={checks.some((c) => c.runningFor !== null)} label="Recherchieren">
                {checks.length === 0 ? "Keine Prüfung offen." : <CheckList checks={checks} />}
              </Row>
            </ul>
          </section>
        );
      })}

      {/* Prüfungen aus Folgen ohne laufende Verarbeitung (z. B. per Klick in einer fertigen Folge) */}
      {(() => {
        const rest = a.checks.filter((c) => !a.sessions.some((s) => s.id === c.sid));
        return rest.length ? (
          <section className="mt-3 card">
            <div className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Weitere Prüfungen</div>
            <ul className="text-[13px]">
              <Row icon={<Search size={15} />} on label="Recherchieren">
                <CheckList checks={rest} showSession />
              </Row>
            </ul>
          </section>
        ) : null;
      })()}
      {a.detailing.length + a.summarizing.length > 0 && (
        <section className="mt-3 card">
          <div className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Dein Auftrag</div>
          <ul className="text-[13px]">
            {a.summarizing.map((d) => (
              <Row key={`o-${d.sid}`} icon={<ListTree size={15} />} on label="Übersicht">
                <OLink href={`/session/${d.sid}`} className="hover:underline">
                  {d.title}
                </OLink>{" "}
                <span className="text-[11px] text-ink-3">– wird geschrieben (seit {d.runningFor} s)</span>
              </Row>
            ))}
            {a.detailing.map((d) => (
              <Row key={d.sid} icon={<ListTree size={15} />} on label="Genauer gliedern">
                <OLink href={`/session/${d.sid}`} className="hover:underline">
                  {d.title}
                </OLink>{" "}
                <span className="text-[11px] text-ink-3">– {d.scope} (seit {d.runningFor} s)</span>
              </Row>
            ))}
          </ul>
        </section>
      )}
      {a.research.length > 0 && (
        <section className="mt-3 card">
          <div className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Rechercheauftrag</div>
          <ul className="text-[13px]">
            {a.research.map((r) => (
              <Row key={r.sid} icon={<BookOpen size={15} />} on label="Kontext recherchieren">
                <OLink href={`/session/${r.sid}`} className="hover:underline">
                  {r.title}
                </OLink>{" "}
                <span className="text-[11px] text-ink-3">– liest Webseite und Shownotes (seit {r.runningFor} s)</span>
              </Row>
            ))}
          </ul>
        </section>
      )}
      <SubscriptionStatus subscription={a.subscription} />
    </>
  );
}

function Row({ icon, on, paused, label, children }: { icon: React.ReactNode; on: boolean; paused?: boolean; label: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 px-4 py-3">
      <span className={`mt-0.5 shrink-0 ${on ? "text-accent" : "text-ink-3"}`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 font-medium">
          {label}
          <span className={`text-[11px] font-normal ${paused ? "text-pending" : on ? "text-accent" : "text-ink-3"}`}>{paused ? "pausiert" : on ? "● aktiv" : "○ ruht"}</span>
        </div>
        <div className="mt-0.5 text-ink-2">{children}</div>
      </div>
    </li>
  );
}

function CheckList({ checks, showSession }: { checks: Activity["checks"]; showSession?: boolean }) {
  return (
    <ul className="mt-1 space-y-1.5">
      {checks.map((c) => (
        <li key={c.claimId} className="flex items-start gap-2">
          {c.runningFor !== null ? <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin text-pending" /> : <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-open" />}
          <OLink href={`/session/${c.sid}/c/${c.claimId}`} className="min-w-0 flex-1 hover:underline">
            <span className="block">{c.text}</span>
            <span className="text-[11px] text-ink-3">
              {c.runningFor !== null ? `sucht seit ${c.runningFor} s` : c.untilHeard !== undefined ? `wartet, kommt bei ${fmtTime(c.untilHeard)}` : "wartet"}
              {showSession ? ` · ${c.sessionTitle}` : ""}
            </span>
          </OLink>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- Verbrauch

const usd = (n: number) => `${n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: n < 0.1 && n > 0 ? 3 : 2 })} $`;
const qty = (n: number, unit: string) =>
  unit === "Tokens"
    ? `${n >= 1e6 ? (n / 1e6).toLocaleString("de-DE", { maximumFractionDigits: 1 }) + " Mio." : Math.round(n / 1000).toLocaleString("de-DE") + " Tsd."} Tokens`
    : unit === "Minuten"
      ? `${n.toLocaleString("de-DE", { maximumFractionDigits: 1 })} Min. Audio`
      : unit === "Suchen"
        ? `${Math.round(n)} Suchen`
        : "";
const MODEL_LABEL: Record<string, string> = {
  "claude-haiku-5-5": "Claude Haiku",
  "claude-sonnet-5-5": "Claude Sonnet",
  "claude-sonnet-5": "Claude Sonnet",
  "claude-opus-5-5": "Claude Opus",
  "claude-opus-5": "Claude Opus",
};
const PURPOSE_COLOR: Record<string, string> = {
  Transkription: "var(--sp2)",
  Gliederung: "var(--accent)",
  Faktencheck: "var(--sp1)",
  Recherche: "var(--sp3)",
  Sprecherzuordnung: "var(--unsup)",
};
const H3 = "text-[12px] font-semibold text-ink-2";

/** „claude-sonnet-5-5 (Abo)“ → „Claude Sonnet (Abo)“, Websuche/Deepgram lesbar benennen. */
function serviceLabel(r: { service: string; model: string }) {
  if (r.service === "Claude") {
    const abo = r.model.endsWith(" (Abo)");
    const base = abo ? r.model.slice(0, -6) : r.model;
    return `${MODEL_LABEL[base] ?? base}${abo ? " (Abo)" : ""}`;
  }
  if (r.service === "Websuche") return r.model.endsWith("(Abo)") ? "Websuche (Abo)" : "Websuche";
  if (r.service === "Deepgram") return "Deepgram";
  return r.service;
}

/** Aufklappbarer Abschnitt; der Zustand bleibt im Browser gespeichert. */
function Fold({ id, title, right, defaultOpen = false, children }: { id: string; title: React.ReactNode; right?: React.ReactNode; defaultOpen?: boolean; children: React.ReactNode }) {
  const key = `usage-fold:${id}`;
  const [open, setOpen] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? defaultOpen : v === "1";
    } catch {
      return defaultOpen;
    }
  });
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(key, open ? "0" : "1");
    } catch {}
  };
  return (
    <div className="border-t border-line">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full items-baseline gap-2 py-2 text-left hover:text-ink">
        <ChevronRight size={12} className={`shrink-0 self-center text-ink-3 transition-transform ${open ? "rotate-90" : ""}`} />
        <span className="min-w-0 truncate font-semibold">{title}</span>
        {right !== undefined && <span className="ml-auto shrink-0 font-semibold tabular-nums">{right}</span>}
      </button>
      {open && <div className="pb-3 pl-5">{children}</div>}
    </div>
  );
}

/** Tabelle „Dienst · Menge · Kosten“. */
function ServiceRows({ rows }: { rows: { service: string; model: string; unit: string; quantity: number; usd: number }[] }) {
  return (
    <div className="grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-0.5 text-[11px]">
      {rows.map((r) => (
        <Fragment key={`${r.service}|${r.model}|${r.unit}`}>
          <span className="truncate">{r.service === "Ohne Aufschlüsselung" ? `${r.service} (${r.model})` : serviceLabel(r)}</span>
          <span className="text-right text-ink-3 tabular-nums">{qty(r.quantity, r.unit)}</span>
          <span className="text-right tabular-nums">{usd(r.usd)}</span>
        </Fragment>
      ))}
    </div>
  );
}

type UsageResponse = UsageReport & { current: SessionUsage | null; throttleUsd: number };

function UsageView({ snap, byStage }: { snap: Snapshot | null; byStage?: Activity["subscription"]["byStage"] }) {
  const sid = snap?.session.id;
  const [r, setR] = useState<UsageResponse | null>(null);
  useEffect(() => {
    const load = () =>
      fetch(`/api/usage${sid ? `?session=${encodeURIComponent(sid)}` : ""}`)
        .then((x) => x.json())
        .then(setR)
        .catch(() => {});
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [sid]);
  if (!r) return <Loader2 size={16} className="animate-spin text-ink-3" />;
  const others = r.bySession.filter((s) => s.id !== sid);
  return (
    <div className="text-[12px] leading-snug">
      <p className="mt-3 text-[11px] text-ink-3">Geschätzte Kosten auf Basis der Listenpreise.</p>

      {sid && snap && r.current && <CurrentSession u={r.current} snap={snap} throttleUsd={r.throttleUsd} />}
      {sid && snap && !r.current && <p className="mt-3 text-ink-3">Für diese Folge ist noch nichts angefallen.</p>}

      <div className="mt-3">
        <Fold id="total" title="Gesamt, alle Folgen" right={usd(r.totalUsd)} defaultOpen={!sid}>
          {r.byService.length ? <ServiceRows rows={r.byService} /> : <div className="text-ink-3">Noch kein Verbrauch.</div>}
          {r.byDay.length > 1 && <Days days={r.byDay} />}
        </Fold>

        <Fold id="others" title={sid ? `Andere Folgen (${others.length})` : `Folgen (${others.length})`} defaultOpen={!sid}>
          <div className="divide-y divide-line">
            {others.map((s) => (
              <OtherSession key={s.id} s={s} />
            ))}
            {!others.length && <div className="py-1 text-ink-3">Keine weiteren Folgen mit Verbrauch.</div>}
          </div>
        </Fold>

        {byStage && byStage.length > 0 && <Fold id="abo-activity" title="Abo-Aufrufe der App · letzte 24 Stunden">
          <ul className="space-y-1">
            {byStage.map(({ stage, calls, tokens }) => <li key={stage} className="flex flex-wrap justify-between gap-x-3">
              <span>{stageLabel(stage)}</span><span className="tabular-nums text-ink-2">{calls} {calls === 1 ? "Aufruf" : "Aufrufe"} · {num(tokens)} Tokens</span>
            </li>)}
          </ul>
          <p className="mt-2 text-[11px] text-ink-3">Die Tokenzahlen lassen sich nicht direkt in Abo-Auslastung umrechnen.</p>
        </Fold>}
        <Fold id="limits" title="API-Limits & Guthaben">
          <LimitsSection />
        </Fold>
      </div>

      <div className="flex flex-wrap gap-3 border-t border-line pt-2 text-[11px] text-ink-3">
        <OLink href="/analytics" className="flex items-center gap-1 hover:text-ink">
          Auswertung öffnen <ChevronRight size={10} />
        </OLink>
        <a href="https://console.anthropic.com/settings/billing" target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:text-ink">
          Anthropic-Guthaben <ExternalLink size={10} />
        </a>
        <a href="https://console.deepgram.com" target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:text-ink">
          Deepgram <ExternalLink size={10} />
        </a>
      </div>
    </div>
  );
}

/** Die gerade geöffnete Folge: Summe, Anteile nach Zweck, Kennzahlen und Kostenbremse. */
function CurrentSession({ u, snap, throttleUsd }: { u: SessionUsage; snap: Snapshot; throttleUsd: number }) {
  const checked = snap.claims.filter((c) => !["unchecked", "pending", "not_checkable"].includes(c.verdict)).length;
  const checkUsd = u.byPurpose.find((p) => p.purpose === "Faktencheck")?.usd ?? 0;
  const minutes = u.byService.filter((r) => r.service === "Deepgram").reduce((n, r) => n + r.quantity, 0);
  const viaAbo = u.byService.some((r) => r.model.endsWith("(Abo)"));
  const parts = [...u.byPurpose.filter((p) => p.usd > 0 || p.aboTokens > 0), ...(u.untracked > 0.0001 ? [{ purpose: "ohne Aufschlüsselung", usd: u.untracked, calls: 0, aboTokens: 0 }] : [])];
  const t = snap.session.throttle;
  const brake = Math.min(1, u.claudeUsd / throttleUsd);
  return (
    <div className="card mt-3 p-3">
      <div className="flex items-baseline gap-2">
        <span className={H3}>Diese Folge</span>
        <span className="ml-auto text-base font-semibold tabular-nums">{usd(u.usd)}</span>
      </div>
      <div className="truncate text-[11px] text-ink-3">{snap.session.title}</div>

      {u.usd > 0 && (
        <div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-surface-2">
          {parts.map((p) => (
            <span key={p.purpose} title={`${stageLabel(p.purpose)}: ${usd(p.usd)}`} style={{ width: `${(p.usd / u.usd) * 100}%`, background: PURPOSE_COLOR[p.purpose] ?? "var(--open)" }} />
          ))}
        </div>
      )}
      <div className="mt-2 grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-0.5 text-[11px]">
        {parts.map((p) => (
          <Fragment key={p.purpose}>
            <span className="size-2 rounded-full" style={{ background: PURPOSE_COLOR[p.purpose] ?? "var(--open)" }} />
            <span className="truncate">{stageLabel(p.purpose)}{p.aboTokens > 0 && <span className="text-ink-3"> · {num(p.aboTokens)} Abo-Tokens</span>}</span>
            <span className="text-right tabular-nums">{p.usd === 0 && p.aboTokens > 0 ? "im Abo" : usd(p.usd)}</span>
          </Fragment>
        ))}
      </div>

      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-ink-3">
        <span>
          {checked} {checked === 1 ? "Aussage" : "Aussagen"} geprüft{checked > 0 && checkUsd > 0 ? ` · ≈ ${usd(checkUsd / checked)} pro Aussage` : ""}
        </span>
        {minutes >= 1 && (
          <span>
            {Math.round(minutes)} Min. Audio · ≈ {usd((u.usd / minutes) * 60)} pro Stunde
          </span>
        )}
        {viaAbo && <span>Claude-Abo in den Nutzungsdaten enthalten</span>}
        {u.claudeList.usd > 0 && (
          <span title="Was die Claude-Aufrufe dieser Folge über die API kosten würden, auch wenn das Abo zahlt">
            Listenpreis Claude {u.claudeList.complete ? "" : "≥ "}{usd(u.claudeList.usd)}
          </span>
        )}
      </div>

      <div className="mt-2.5">
        <div className="flex items-baseline text-[11px]">
          <span>Kostenbremse</span>
          <span className="ml-auto text-ink-3 tabular-nums">
            {t === "on" ? "aktiv – prüft sparsamer" : t === "undone" ? "aufgehoben" : `Claude ${usd(u.claudeUsd)} von ${usd(throttleUsd)}`}
          </span>
        </div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2">
          <div className="h-full rounded-full" style={{ width: `${brake * 100}%`, background: t === "on" ? "var(--warn)" : brake > 0.8 ? "var(--warn)" : "var(--accent)" }} />
        </div>
      </div>

      <Disclosure label="Nach Dienst und Modell" className="mt-2.5 text-[11px]">
        <div className="mt-1.5"><ServiceRows rows={u.byService} /></div>
      </Disclosure>
    </div>
  );
}

/** Kleines Tagesdiagramm der letzten Tage. */
function Days({ days }: { days: UsageReport["byDay"] }) {
  const list = [...days].slice(0, 14).reverse();
  const max = Math.max(...list.map((d) => d.usd), 0.01);
  return (
    <div className="mt-3">
      <div className="mb-1 text-[11px] text-ink-3">Pro Tag (letzte {list.length})</div>
      <div className="flex h-12 items-end gap-0.5">
        {list.map((d) => (
          <span key={d.day} title={`${new Date(d.day).toLocaleDateString("de-DE")}: ${usd(d.usd)}`} className="min-h-px flex-1 rounded-sm bg-accent/70" style={{ height: `${(d.usd / max) * 100}%` }} />
        ))}
      </div>
    </div>
  );
}

function OtherSession({ s }: { s: UsageReport["bySession"][number] }) {
  const [open, setOpen] = useState(false);
  const hasParts = s.parts.length > 0 || s.untracked > 0.0001;
  return (
    <div className="py-1.5">
      <div className="flex items-baseline gap-2">
        <button type="button" onClick={() => setOpen(!open)} disabled={!hasParts} aria-expanded={open} className="self-center text-ink-3 hover:text-ink disabled:opacity-0" aria-label="Aufschlüsselung">
          <ChevronRight size={11} className={`transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
        {s.exists ? (
          <OLink href={`/session/${s.id}`} className="min-w-0 truncate hover:underline">
            {s.title}
          </OLink>
        ) : (
          <span className="min-w-0 truncate text-ink-3">{s.title} (gelöscht)</span>
        )}
        <span className="ml-auto shrink-0 tabular-nums">{usd(s.usd)}</span>
      </div>
      {open && (
        <div className="mt-0.5 grid grid-cols-[1fr_auto] gap-x-3 pl-5 text-[11px] text-ink-3">
          {s.parts.map((p) => (
            <Fragment key={p.purpose}>
              <span className="truncate">{stageLabel(p.purpose)}</span>
              <span className="tabular-nums">{usd(p.usd)}</span>
            </Fragment>
          ))}
          {s.untracked > 0.0001 && (
            <Fragment>
              <span className="truncate">ohne Aufschlüsselung</span>
              <span className="tabular-nums">{usd(s.untracked)}</span>
            </Fragment>
          )}
        </div>
      )}
    </div>
  );
}

const num = (n: number) => (n >= 1e6 ? `${(n / 1e6).toLocaleString("de-DE", { maximumFractionDigits: 1 })} Mio.` : n >= 1e4 ? `${Math.round(n / 1000).toLocaleString("de-DE")} Tsd.` : n.toLocaleString("de-DE"));
const clock = (t: number) => new Date(t).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });

/** Balken „frei / Obergrenze pro Minute“. Unter 20 % frei wird er rot. */
function LimitBar({ label, b }: { label: string; b?: Bucket }) {
  if (!b || !b.limit) return null;
  const free = Math.max(0, Math.min(1, b.remaining / b.limit));
  return (
    <>
      <span className="text-ink-3">{label}</span>
      <span className="relative h-1.5 self-center overflow-hidden rounded-full bg-surface-2">
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${free * 100}%`, background: free < 0.2 ? "var(--bad)" : "var(--accent)" }} />
      </span>
      <span className="text-right tabular-nums text-ink-3">
        {num(b.remaining)} / {num(b.limit)}
      </span>
    </>
  );
}

/** Rate-Limits von Anthropic (aus den Antwort-Headern) und das Deepgram-Guthaben. */
function LimitsSection() {
  const [l, setL] = useState<LimitsReport | null>(null);
  useEffect(() => {
    const load = () => fetch("/api/limits").then((x) => (x.ok ? x.json() : null)).then(setL).catch(() => {});
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, []);
  return (
    <div>
      {!l ? (
        <Loader2 size={14} className="animate-spin text-ink-3" />
      ) : (
        <div className="space-y-2.5">
          <div>
            <div className="font-medium">Anthropic</div>
            {l.anthropic.creditEmptyAt && (
              <div className="mt-0.5 rounded bg-surface-2 px-2 py-1 text-[11px]">Guthaben aufgebraucht (seit {clock(l.anthropic.creditEmptyAt)}). Bitte in der Anthropic-Konsole aufladen.</div>
            )}
            {l.anthropic.models.map((m) => (
              <div key={m.model} className="mt-1">
                <div className="text-[11px]">
                  {MODEL_LABEL[m.model] ?? m.model} <span className="text-ink-3">· pro Minute, Stand {clock(m.at)}</span>
                </div>
                <div className="mt-0.5 grid grid-cols-[auto_1fr_auto] gap-x-2 gap-y-0.5 pl-2 text-[11px]">
                  <LimitBar label="Anfragen" b={m.requests} />
                  <LimitBar label="Eingabe-Tokens" b={m.inputTokens} />
                  <LimitBar label="Ausgabe-Tokens" b={m.outputTokens} />
                </div>
              </div>
            ))}
            {!l.anthropic.models.length && !l.anthropic.creditEmptyAt && <div className="text-[11px] text-ink-3">Die Limits erscheinen nach dem ersten API-Aufruf, der sie meldet.</div>}
            <p className="mt-1 text-[11px] text-ink-3">
              Das Guthaben selbst gibt Anthropic nicht über die API heraus, nur in der Konsole.
              {l.anthropic.rateLimitedAt ? ` Zuletzt ausgebremst um ${clock(l.anthropic.rateLimitedAt)}.` : ""}
            </p>
          </div>
          <div>
            <div className="flex items-baseline gap-2">
              <span className="font-medium">Deepgram</span>
              {l.deepgram && "balances" in l.deepgram && (
                <span className="ml-auto font-semibold tabular-nums">
                  {l.deepgram.balances.length
                    ? l.deepgram.balances.map((b) => (b.units?.toLowerCase() === "usd" ? usd(b.amount) : `${b.amount.toLocaleString("de-DE")} ${b.units}`)).join(" · ")
                    : "kein Guthaben"}
                </span>
              )}
            </div>
            {l.deepgram && "error" in l.deepgram && <div className="text-[11px] text-ink-3">{l.deepgram.error}.</div>}
            {!l.deepgram && <div className="text-[11px] text-ink-3">Kein Deepgram-Key hinterlegt.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Link ohne Neuladen der Seite – eine laufende Aufnahme bleibt bestehen. Schließt das Overlay. */
function OLink({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  const router = useRouter();
  const setOverlay = useStore((x) => x.setOverlay);
  return (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        setOverlay(null);
        router.push(href);
      }}
    >
      {children}
    </a>
  );
}

// ---------------------------------------------------------------- Sprecher

/** Sprecher benennen und Stimmen zusammenlegen, die zur selben Person gehören. */
function SpeakersView() {
  const s = useStore((x) => x.snap);
  const notify = useStore((x) => x.notify);
  const filter = useStore((x) => x.filter);
  const setFilter = useStore((x) => x.setFilter);
  const [sel, setSel] = useState<string[]>([]);
  const [into, setInto] = useState<string>("");
  const [names, setNames] = useState<Record<string, string>>({});
  const studio = useStudio();
  const preview = useVoicePreview(s?.session);
  if (!s) return null;
  const sid = s.session.id;
  const selected = sel.filter((id) => s.speakers.some((sp) => sp.id === id));
  const target = into && selected.includes(into) ? into : selected[0];

  const post = async (body: object) => {
    try {
      const response = await fetch(`/api/sessions/${sid}/speakers`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(await response.text());
      return true;
    } catch (e) {
      notify(e instanceof Error ? e.message : "Zuordnung konnte nicht gespeichert werden.");
      return false;
    }
  };

  const stats = (id: string) => {
    const segs = s.segments.filter((x) => x.speakerId === id);
    const sample = [...segs].sort((a, b) => b.text.length - a.text.length)[0]?.text ?? "";
    return { segs: segs.length, claims: s.claims.filter((c) => c.speakerId === id).length, sample };
  };

  async function rename(id: string) {
    const name = names[id];
    const sp = s!.speakers.find((x) => x.id === id);
    if (name === undefined || !sp || name.trim() === (sp.name ?? "")) return;
    if (!await post({ action: "rename", id, name })) return;
    notify(name.trim() ? `${sp.label} heißt jetzt „${name.trim()}“.` : `Name von ${sp.label} entfernt.`);
  }

  async function merge() {
    const from = selected.filter((x) => x !== target);
    if (!from.length) return;
    if (!await post({ action: "merge", from, into: target })) return;
    if (filter.speakerId && from.includes(filter.speakerId)) setFilter({ speakerId: target });
    const tName = s!.speakers.find((x) => x.id === target);
    notify(`${from.length + 1} Stimmen zusammengelegt zu „${tName?.name || tName?.label}“.`);
    setSel([]);
    setInto("");
  }

  /** KI-Vorschlag annehmen: neue Stimme nach „Weiter mithören“ in den früheren Sprecher legen. */
  async function acceptGuess(id: string, target: string) {
    if (!await post({ action: "merge", from: [id], into: target })) return;
    if (filter.speakerId === id) setFilter({ speakerId: target });
    const sp = s!.speakers.find((x) => x.id === id);
    const t = s!.speakers.find((x) => x.id === target);
    notify(`${sp?.label} zu „${t?.name || t?.label}“ zusammengelegt.`);
    setSel((x) => x.filter((y) => y !== id));
  }

  const guessOf = (id: string) => {
    const g = s.speakers.find((x) => x.id === id)?.guess;
    if (!g) return null;
    return s.speakers.find((x) => x.id === resolveSpeaker(s, g) && x.id !== id) ?? null;
  };

  const toggle = (id: string) => setSel((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));

  return (
    <>
      <h2 className="text-[17px] font-bold">Sprecher</h2>
      <p className="mt-1 text-[13px] text-ink-2">
        Nach dem Weiterhören ordnen wir neue Stimmen anhand des Gesprächskontexts automatisch zu. Jede Zuordnung lässt sich unten lösen. Namen eintragen (Enter speichert). Hat die Erkennung eine Person in mehrere Stimmen aufgeteilt, diese anhaken und zusammenlegen – auch neue Sätze werden dann richtig zugeordnet. Steht nur ein einzelner Absatz bei der falschen Person, im Transkript auf den Namen klicken.
      </p>
      {studio && <VoiceBlobs speakers={s.speakers} samples={voiceSamples(s.segments)} active={preview.active} canPlay={preview.available}
        play={preview.toggle} pick={(sp) => document.getElementById(`speaker-name-${sp.id}`)?.focus()} />}
      {studio && preview.error && <p role="alert" className="mt-2 text-xs text-bad">Hörprobe nicht verfügbar.</p>}
      <ul className="mt-5 space-y-2">
        {s.speakers.map((sp) => {
          const st = stats(sp.id);
          const on = selected.includes(sp.id);
          return (
            <li key={sp.id} className={`rounded-[12px] border bg-surface p-3 transition ${on ? "border-accent" : "border-line"}`}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <button
                  type="button"
                  onClick={() => toggle(sp.id)}
                  className={`grid size-5 shrink-0 place-items-center rounded-md border ${on ? "border-accent bg-accent text-white" : "border-line"}`}
                  aria-label={`${sp.label} zum Zusammenlegen auswählen`}
                  aria-pressed={on}
                >
                  {on && <Check size={13} strokeWidth={3} />}
                </button>
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: `var(--sp${sp.color % 4})` }} />
                <input
                  id={`speaker-name-${sp.id}`}
                  value={names[sp.id] ?? sp.name ?? ""}
                  placeholder={sp.label}
                  onChange={(e) => setNames((n) => ({ ...n, [sp.id]: e.target.value }))}
                  onBlur={() => void rename(sp.id)}
                  onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
                  className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-[14px] font-medium hover:border-line focus:border-accent focus:outline-none"
                />
                <span className="w-full pl-[3.25rem] text-[11px] text-ink-3 tabular-nums">
                  {sp.name ? `${sp.label} · ` : ""}
                  {st.segs} Abschnitte · {st.claims} Aussagen
                </span>
              </div>
              {st.sample && <p className="mt-1.5 line-clamp-2 pl-[3.25rem] text-[12px] text-ink-3 italic">„{st.sample}“</p>}
              {(() => {
                const g = guessOf(sp.id);
                if (!g) return null;
                return (
                  <div className="mt-2 ml-[3.25rem] flex flex-wrap items-center gap-2 rounded-lg bg-accent/5 px-2.5 py-1.5 text-[12px]">
                    <span>
                      Nach dem Weiterhören neu erkannt. Vermutlich dieselbe Person wie <b>{g.name || g.label}</b>.
                    </span>
                    <span className="ml-auto flex gap-1.5">
                      <button onClick={() => void acceptGuess(sp.id, g.id)} className="btn btn-primary btn-sm">
                        Zusammenlegen
                      </button>
                      <button onClick={() => void post({ action: "dismiss_guess", id: sp.id })} className="btn btn-sm">
                        Nein
                      </button>
                    </span>
                  </div>
                );
              })()}
            </li>
          );
        })}
      </ul>

      {!!s.mergedSpeakers?.length && (
        <div className="mt-4 space-y-2">
          <h3 className="text-sm font-semibold">Zugeordnete Stimmen</h3>
          {s.mergedSpeakers.map((sp) => {
            const target = resolveSpeaker(s, sp.id);
            const person = s.speakers.find((x) => x.id === target);
            return (
              <div key={sp.id} className="flex items-center justify-between gap-3 rounded-[12px] border border-line bg-surface p-3 text-[13px]">
                <span>{sp.name || sp.label} → {person?.name || person?.label || target}</span>
                <button className="btn btn-sm shrink-0" onClick={async () => {
                  if (await post({ action: "unmerge", id: sp.id })) notify(`${sp.label} wieder getrennt. Die automatische Zuordnung bleibt für diese Stimme aus.`);
                }}>Zuordnung lösen</button>
              </div>
            );
          })}
        </div>
      )}

      {selected.length >= 2 && (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-[10px] bg-accent/8 p-3 text-[13px]">
          <Merge size={15} className="text-accent" />
          <span>{selected.length} Stimmen zusammenlegen zu</span>
          <select value={target} onChange={(e) => setInto(e.target.value)} className="field h-7 w-auto font-medium">
            {selected.map((id) => {
              const sp = s.speakers.find((x) => x.id === id);
              return (
                <option key={id} value={id}>
                  {names[id] || sp?.name || sp?.label}
                </option>
              );
            })}
          </select>
          <button onClick={() => void merge()} className="btn btn-primary ml-auto">
            Zusammenlegen
          </button>
        </div>
      )}
      {selected.length === 1 && <p className="mt-3 text-xs text-ink-3">Noch mindestens eine weitere Stimme anhaken, um zusammenzulegen.</p>}
    </>
  );
}

// ---------------------------------------------------------------- Kontext zur Folge

/** Rechercheauftrag: Notizen/Titel/Links → Claude recherchiert ein Dossier, das Gliederung und Prüfung nutzen. */
function ContextView() {
  const s = useStore((x) => x.snap);
  const notify = useStore((x) => x.notify);
  const [notes, setNotes] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!s) return null;
  const ss = s.session;
  const val = notes ?? (ss.contextNotes || (ss.source === "episode" ? [ss.title, ss.sourceUrl].filter(Boolean).join("\n") : ""));
  const running = ss.contextStatus === "running";

  async function send(research: boolean) {
    setBusy(true);
    const res = await fetch(`/api/sessions/${ss.id}/context`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes: val, research }),
    });
    const data = await res.json();
    setBusy(false);
    if (!res.ok) return notify(data.error ?? "Fehler");
    notify(research ? "Recherche gestartet – dauert meist unter einer Minute." : "Notizen gespeichert.");
  }

  return (
    <>
      <h2 className="text-[17px] font-bold">Kontext zur Folge</h2>
      <p className="mt-1 text-[13px] text-ink-2">
        Titel der Sendung, Link zur Webseite oder Shownotes, Namen der Hosts – Claude liest das, recherchiert ein kurzes Dossier und nutzt es für Gliederung, Namen der Sprecher und den Faktencheck. Der Verbrauch hängt von den benötigten Quellen und dem gewählten Zugang ab.
      </p>
      {ss.contextStatus === "needs_link" && <p role="status" className="mt-3 text-sm text-ink-2">Welche Folge hörst du? Die Recherche war nicht eindeutig. Füge hier den Link zur Folge oder die Shownotes ein und starte die Recherche erneut.</p>}
      {ss.source === "demo" ? (
        <p className="mt-5 text-sm text-ink-3">In der Demo nicht verfügbar.</p>
      ) : (
        <>
          <textarea
            value={val}
            onChange={(e) => setNotes(e.target.value)}
            rows={5}
            placeholder={"z. B. Name der Sendung und Folge\nhttps://… (Webseite, Seite zur Folge oder Shownotes)\nHosts: …"}
            className="field mt-4 leading-relaxed"
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              disabled={busy || running || !val.trim()}
              onClick={() => void send(true)}
              className="btn btn-primary"
            >
              {running ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
              {running ? "Recherchiere …" : ss.contextDossier ? "Neu recherchieren" : "Recherchieren"}
            </button>
            <button
              disabled={busy || val === ss.contextNotes}
              onClick={() => void send(false)}
              className="btn"
            >
              Nur Notizen speichern
            </button>
          </div>
          <p className="mt-2 text-xs text-ink-3">Manche Sender sperren das automatische Abrufen ihrer Seiten. Dann einfach den Text der Shownotes hier hineinkopieren – das funktioniert immer.</p>
          {ss.contextStatus === "error" && <p className="mt-2 text-xs text-bad">Die letzte Recherche ist fehlgeschlagen – bitte erneut versuchen.</p>}
        </>
      )}

      {ss.source !== "demo" && <FocusSection key={ss.id} />}

      {ss.contextDossier && (
        <section className="mt-3 card p-4">
          <div className="mb-2 text-[12px] font-semibold text-ink-2">Hintergrund zur Folge</div>
          <Dossier text={ss.contextDossier} />
        </section>
      )}
      <p className="mt-4 text-xs text-ink-3">Gilt ab der nächsten Gliederung und Prüfung. Bereits Gegliedertes bleibt, wie es ist; einzelne Aussagen kannst du mit „Erneut prüfen“ mit Kontext neu prüfen lassen.</p>
    </>
  );
}

/** Wie die App das Gespräch einschätzt – und was dem Hörer davon wichtig ist. */
function FocusSection() {
  const s = useStore((x) => x.snap);
  const notify = useStore((x) => x.notify);
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!s) return null;
  const val = text ?? s.session.focus ?? "";

  async function save() {
    setBusy(true);
    const res = await fetch(`/api/sessions/${s!.session.id}/focus`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ focus: val }) });
    const data = await res.json();
    setBusy(false);
    notify(res.ok ? "Gespeichert – die Gewichtung wird angepasst, das dauert wenige Sekunden." : data.error ?? "Fehler");
  }

  return (
    <section className="mt-3 card p-4">
      <div className="mb-2 text-[12px] font-semibold text-ink-2">Gesprächsstil</div>
      <p className="text-[13px] leading-relaxed text-ink-2">{s.session.profile || "Entsteht nach den ersten Minuten."}</p>
      <label className="mt-3 block text-[13px] font-medium" htmlFor="focus">Worauf soll die App achten?</label>
      <textarea
        id="focus"
        value={val}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        placeholder="z. B. Mich interessiert vor allem die Technik, weniger die Firmenpolitik."
        className="field mt-1"
      />
      <button type="button" disabled={busy || val.trim() === (s.session.focus ?? "")} onClick={() => void save()} className="btn btn-primary mt-2">
        Übernehmen
      </button>
    </section>
  );
}

/** Minimaler Markdown-Renderer für das Dossier: Überschriften, Aufzählungen, Links, Fett. */
function Dossier({ text }: { text: string }) {
  const inline = (t: string) =>
    t.split(/(\[[^\]]+\]\(https?:\/\/[^)]+\)|https?:\/\/[^\s)]+|\*\*[^*]+\*\*)/g).map((p, i) => {
      const md = p.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
      if (md)
        return (
          <a key={i} href={md[2]} target="_blank" rel="noreferrer" className="text-accent hover:underline">
            {md[1]}
          </a>
        );
      if (/^https?:\/\//.test(p))
        return (
          <a key={i} href={p} target="_blank" rel="noreferrer" className="break-all text-accent hover:underline">
            {p.replace(/^https?:\/\//, "")}
          </a>
        );
      if (/^\*\*.+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
      return p;
    });
  return (
    <div className="space-y-1 text-[13px] leading-relaxed">
      {text.split("\n").map((line, i) => {
        const l = line.trim();
        if (!l) return null;
        if (/^#{1,4}\s/.test(l)) return <h4 key={i} className="pt-2 text-[13px] font-semibold first:pt-0">{inline(l.replace(/^#+\s/, ""))}</h4>;
        if (/^[-*]\s/.test(l))
          return (
            <p key={i} className="flex gap-2 text-ink-2">
              <span className="text-ink-3">•</span>
              <span>{inline(l.slice(2))}</span>
            </p>
          );
        return (
          <p key={i} className="text-ink-2">
            {inline(l)}
          </p>
        );
      })}
    </div>
  );
}
