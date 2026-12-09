"use client";
import { Activity as ActivityIcon, BookOpen, Check, Ear, ExternalLink, ListTree, Loader2, Merge, Receipt, Search, X } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useStore } from "@/lib/store";
import type { Activity } from "@/lib/pipeline";
import type { UsageReport } from "@/lib/db";

type Tab = "usage" | "activity" | "speakers" | "context";
const TAB_LABEL: Record<Tab, string> = { activity: "Aktivität", usage: "Verbrauch", context: "Kontext", speakers: "Sprecher" };

/**
 * Kleines Fenster direkt am jeweiligen Knopf (wie ein Einstellungs-Popover). Muss in einem
 * `relative`-Container neben dem Knopf stehen. Nichts wird abgedunkelt oder blockiert; Esc, das X
 * oder ein Klick außerhalb klappt es zu.
 */
export function Overlays({ id, align = "right" }: { id: Tab; align?: "left" | "right" }) {
  const open = useStore((x) => x.overlay === id);
  const setOverlay = useStore((x) => x.setOverlay);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // vor allen anderen Esc-Handlern (Ebene hoch, Transkript) abfangen
      e.stopImmediatePropagation();
      setOverlay(null);
    };
    const onDown = (e: MouseEvent) => {
      // Klicks im Fenster oder auf den zugehörigen Knopf (gleicher Container) nicht abfangen
      if (ref.current?.parentElement?.contains(e.target as Node)) return;
      setOverlay(null);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open, setOverlay]);
  if (!open) return null;
  return (
    <section
      ref={ref}
      aria-label={TAB_LABEL[id]}
      className={`absolute top-full z-50 mt-2 max-h-[70vh] w-[min(26rem,calc(100vw-2rem))] cursor-auto overflow-y-auto rounded-2xl border border-line bg-bg p-4 text-left text-ink shadow-xl ${align === "right" ? "right-0" : "left-0"}`}
    >
      <button onClick={() => setOverlay(null)} className="absolute top-2.5 right-2.5 rounded-full p-1.5 text-ink-3 hover:bg-surface-2 hover:text-ink" title="Schließen (Esc)">
        <X size={14} />
      </button>
      {id === "usage" ? <UsageView /> : id === "speakers" ? <SpeakersView /> : id === "context" ? <ContextView /> : <ActivityView />}
    </section>
  );
}

/** Kleine Knöpfe für die Kopfleiste der Startseite. */
export function HomeButtons() {
  const setOverlay = useStore((x) => x.setOverlay);
  return (
    <>
      <ActivityButton />
      <div className="relative">
        <button onClick={() => setOverlay("usage")} className="rounded-full p-2.5 text-ink-3 hover:bg-surface-2 hover:text-ink" title="Verbrauch">
          <Receipt size={18} />
        </button>
        <Overlays id="usage" />
      </div>
    </>
  );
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
  const listening = a?.sessions.some((s) => s.listening);
  const analyzing = a?.sessions.some((s) => s.analyzingFor !== null);
  const researching = (a?.checks.filter((c) => c.runningFor !== null).length ?? 0) + (a?.research.length ?? 0);
  const idle = !listening && !analyzing && !researching;
  const parts = [listening && "hört zu", analyzing && "gliedert", researching && `recherchiert (${researching})`].filter(Boolean).join(", ");
  return (
    <div className="relative">
    <button
      onClick={() => setOverlay("activity")}
      className="flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1.5 text-xs text-ink-3 hover:border-ink-3 hover:text-ink"
      title={idle ? "Gerade läuft nichts – Klick für Details" : `Läuft gerade: ${parts}`}
    >
      {idle ? (
        <ActivityIcon size={14} />
      ) : (
        <>
          {listening && <Ear size={14} className="text-bad" />}
          {analyzing && <ListTree size={14} className="animate-pulse text-accent" />}
          {researching > 0 && (
            <span className="flex items-center gap-0.5 text-pending">
              <Search size={13} className="animate-pulse" />
              <span className="font-medium tabular-nums">{researching}</span>
            </span>
          )}
        </>
      )}
      <span className="hidden xl:inline">{idle ? "Aktivität" : parts}</span>
    </button>
    <Overlays id="activity" />
    </div>
  );
}

function ActivityView() {
  const a = useActivity(1500);
  if (!a) return <Loader2 size={16} className="animate-spin text-ink-3" />;
  return (
    <>
      <h2 className="text-xl font-semibold">Was gerade läuft</h2>
      <p className="mt-1 text-[13px] text-ink-2">Zuhören (Deepgram), Gliedern (Claude Haiku) und Recherchieren (Claude mit Websuche) – live aktualisiert.</p>

      {a.sessions.length === 0 && a.checks.length === 0 && a.research.length === 0 && (
        <p className="mt-6 rounded-xl border border-dashed border-line p-6 text-center text-sm text-ink-3">Gerade läuft nichts – es entstehen keine Kosten.</p>
      )}

      {a.sessions.map((s) => {
        const checks = a.checks.filter((c) => c.sid === s.id);
        return (
          <section key={s.id} className="mt-6 rounded-xl border border-line bg-surface">
            <OLink href={`/session/${s.id}`} className="block truncate border-b border-line px-4 py-2.5 text-[13px] font-semibold hover:underline">
              {s.title}
            </OLink>
            <ul className="divide-y divide-line text-[13px]">
              {s.source === "live" && (
                <Row icon={<Ear size={15} />} on={s.listening} label="Zuhören">
                  {s.listening ? "Audio kommt an und wird transkribiert." : "Gerade kein Audio – Aufnahme pausiert oder beendet."}
                </Row>
              )}
              <Row icon={<ListTree size={15} />} on={s.analyzingFor !== null} label="Gliedern">
                {s.analyzingFor !== null
                  ? `Claude ordnet gerade Themen und Fakten zu (seit ${s.analyzingFor} s).`
                  : s.pausedUntil
                    ? `Pausiert – neuer Versuch in ${Math.max(0, Math.round((s.pausedUntil - Date.now()) / 1000))} s. ${s.progress}`
                    : s.waitingAudio > 0
                      ? `Wartet auf genug neues Gespräch (${s.waitingAudio} s gesammelt).`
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
          <section className="mt-6 rounded-xl border border-line bg-surface">
            <div className="border-b border-line px-4 py-2.5 text-[13px] font-semibold">Weitere Prüfungen</div>
            <ul className="text-[13px]">
              <Row icon={<Search size={15} />} on label="Recherchieren">
                <CheckList checks={rest} showSession />
              </Row>
            </ul>
          </section>
        ) : null;
      })()}
      {a.research.length > 0 && (
        <section className="mt-6 rounded-xl border border-line bg-surface">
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
      <p className="mt-4 text-xs text-ink-3">Es laufen höchstens 3 Prüfungen gleichzeitig, weitere warten in der Schlange.</p>
    </>
  );
}

function Row({ icon, on, label, children }: { icon: React.ReactNode; on: boolean; label: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 px-4 py-3">
      <span className={`mt-0.5 shrink-0 ${on ? "text-accent" : "text-ink-3"}`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 font-medium">
          {label}
          <span className={`text-[11px] font-normal ${on ? "text-accent" : "text-ink-3"}`}>{on ? "● aktiv" : "○ ruht"}</span>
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
            <span className="line-clamp-2">{c.text}</span>
            <span className="text-[11px] text-ink-3">
              {c.runningFor !== null ? `sucht seit ${c.runningFor} s` : "wartet"}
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
const COLOR: Record<string, string> = { Claude: "var(--accent)", Websuche: "var(--sp1)", Deepgram: "var(--sp2)", "Ohne Aufschlüsselung": "var(--open)" };
const H2 = "mt-7 mb-2.5 text-[12px] font-semibold tracking-wide text-ink-3 uppercase";

function UsageView() {
  const [r, setR] = useState<UsageReport | null>(null);
  useEffect(() => {
    const load = () => fetch("/api/usage").then((x) => x.json()).then(setR);
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  if (!r) return <Loader2 size={16} className="animate-spin text-ink-3" />;
  const max = Math.max(...r.byService.map((x) => x.usd), 0.0001);
  const maxSession = Math.max(...r.bySession.map((x) => x.usd), 0.0001);
  return (
    <>
      <h2 className="text-xl font-semibold">Verbrauch</h2>
      <p className="mt-1 text-[13px] text-ink-2">Von der App aus den Listenpreisen berechnet – kann leicht von der Abrechnung abweichen.</p>

      <div className="mt-5 rounded-xl border border-line bg-surface p-4">
        <div className="text-[12px] text-ink-3">Gesamt</div>
        <div className="mt-0.5 text-3xl font-semibold tabular-nums">{usd(r.totalUsd)}</div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-3">
          {r.byPurpose.map((p) => (
            <span key={p.purpose}>
              {p.purpose}: <span className="font-medium text-ink-2 tabular-nums">{usd(p.usd)}</span>
            </span>
          ))}
        </div>
      </div>

      <h3 className={H2}>Nach Dienst</h3>
      <div className="space-y-2">
        {r.byService.map((s) => (
          <div key={s.service + s.model} className="rounded-xl border border-line bg-surface px-4 py-2.5">
            <div className="flex items-baseline gap-2">
              <span className="font-medium">{s.service === "Claude" ? (MODEL_LABEL[s.model] ?? s.model) : s.service}</span>
              <span className="text-[12px] text-ink-3">{s.service === "Deepgram" ? s.model : s.service === "Websuche" ? "über Claude" : s.service === "Claude" ? "Anthropic" : s.model}</span>
              <span className="ml-auto font-semibold tabular-nums">{usd(s.usd)}</span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full" style={{ width: `${(s.usd / max) * 100}%`, background: COLOR[s.service] ?? "var(--ink-3)" }} />
            </div>
            {s.unit && <div className="mt-1 text-[12px] text-ink-3">{qty(s.quantity, s.unit)}</div>}
          </div>
        ))}
        {!r.byService.length && <div className="text-sm text-ink-3">Noch kein Verbrauch.</div>}
      </div>

      <h3 className={H2}>Nach Folge</h3>
      <div className="divide-y divide-line rounded-xl border border-line bg-surface">
        {r.bySession.map((s) => (
          <div key={s.id} className="px-4 py-2.5">
            <div className="flex items-baseline gap-3">
              <span className={`truncate ${s.exists ? "font-medium" : "text-ink-3"}`}>
                {s.title}
                {s.exists ? "" : " (gelöscht)"}
              </span>
              <span className="ml-auto shrink-0 font-semibold tabular-nums">{usd(s.usd)}</span>
            </div>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-ink-3" style={{ width: `${(s.usd / maxSession) * 100}%` }} />
            </div>
          </div>
        ))}
      </div>

      {r.byDay.length > 0 && (
        <>
          <h3 className={H2}>Nach Tag</h3>
          <div className="divide-y divide-line rounded-xl border border-line bg-surface text-[13px]">
            {r.byDay.map((d) => (
              <div key={d.day} className="flex px-4 py-2">
                <span>{new Date(d.day).toLocaleDateString("de-DE", { weekday: "short", day: "numeric", month: "long" })}</span>
                <span className="ml-auto tabular-nums">{usd(d.usd)}</span>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="mt-6 space-y-1 text-[12px] text-ink-3">
        <p>Das tatsächliche Guthaben siehst du bei den Anbietern:</p>
        <a href="https://console.anthropic.com/settings/billing" target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:text-ink">
          Anthropic – Plans & Billing <ExternalLink size={11} />
        </a>
        <a href="https://console.deepgram.com" target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:text-ink">
          Deepgram – Usage <ExternalLink size={11} />
        </a>
      </div>
    </>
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
  if (!s) return null;
  const sid = s.session.id;

  const post = (body: object) =>
    fetch(`/api/sessions/${sid}/speakers`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const stats = (id: string) => {
    const segs = s.segments.filter((x) => x.speakerId === id);
    const sample = [...segs].sort((a, b) => b.text.length - a.text.length)[0]?.text ?? "";
    return { segs: segs.length, claims: s.claims.filter((c) => c.speakerId === id).length, sample };
  };

  async function rename(id: string) {
    const name = names[id];
    const sp = s!.speakers.find((x) => x.id === id);
    if (name === undefined || !sp || name.trim() === (sp.name ?? "")) return;
    await post({ action: "rename", id, name });
    notify(name.trim() ? `${sp.label} heißt jetzt „${name.trim()}“.` : `Name von ${sp.label} entfernt.`);
  }

  async function merge() {
    const target = into || sel[0];
    const from = sel.filter((x) => x !== target);
    if (!from.length) return;
    await post({ action: "merge", from, into: target });
    if (filter.speakerId && from.includes(filter.speakerId)) setFilter({ speakerId: target });
    const tName = s!.speakers.find((x) => x.id === target);
    notify(`${from.length + 1} Stimmen zusammengelegt zu „${tName?.name || tName?.label}“.`);
    setSel([]);
    setInto("");
  }

  /** KI-Vorschlag annehmen: neue Stimme nach „Weiter mithören“ in den früheren Sprecher legen. */
  async function acceptGuess(id: string, target: string) {
    await post({ action: "merge", from: [id], into: target });
    if (filter.speakerId === id) setFilter({ speakerId: target });
    const sp = s!.speakers.find((x) => x.id === id);
    const t = s!.speakers.find((x) => x.id === target);
    notify(`${sp?.label} zu „${t?.name || t?.label}“ zusammengelegt.`);
    setSel((x) => x.filter((y) => y !== id));
  }

  const guessOf = (id: string) => {
    const g = s.speakers.find((x) => x.id === id)?.guess;
    if (!g) return null;
    return s.speakers.find((x) => x.id === (s.speakerAliases?.[g] ?? g) && x.id !== id) ?? null;
  };

  const toggle = (id: string) => setSel((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const target = into && sel.includes(into) ? into : sel[0];

  return (
    <>
      <h2 className="text-xl font-semibold">Sprecher</h2>
      <p className="mt-1 text-[13px] text-ink-2">
        Namen eintragen (Enter speichert). Hat die Erkennung eine Person in mehrere Stimmen aufgeteilt, diese anhaken und zusammenlegen – auch neue Sätze werden dann richtig zugeordnet.
      </p>
      <ul className="mt-5 space-y-2">
        {s.speakers.map((sp) => {
          const st = stats(sp.id);
          const on = sel.includes(sp.id);
          return (
            <li key={sp.id} className={`rounded-xl border bg-surface p-3 transition ${on ? "border-accent" : "border-line"}`}>
              <div className="flex items-center gap-3">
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
                  value={names[sp.id] ?? sp.name ?? ""}
                  placeholder={sp.label}
                  onChange={(e) => setNames((n) => ({ ...n, [sp.id]: e.target.value }))}
                  onBlur={() => void rename(sp.id)}
                  onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
                  className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-[14px] font-medium hover:border-line focus:border-accent focus:outline-none"
                />
                <span className="shrink-0 text-[11px] text-ink-3 tabular-nums">
                  {sp.name ? `${sp.label} · ` : ""}
                  {st.segs} Abschnitte · {st.claims} Fakten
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
                      <button onClick={() => void acceptGuess(sp.id, g.id)} className="rounded-full bg-ink px-3 py-1 font-medium text-bg">
                        Zusammenlegen
                      </button>
                      <button onClick={() => void post({ action: "dismiss_guess", id: sp.id })} className="rounded-full border border-line px-3 py-1">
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

      {sel.length >= 2 && (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-accent/40 bg-accent/5 p-3 text-[13px]">
          <Merge size={15} className="text-accent" />
          <span>{sel.length} Stimmen zusammenlegen zu</span>
          <select value={target} onChange={(e) => setInto(e.target.value)} className="rounded-lg border border-line bg-surface px-2 py-1 font-medium">
            {sel.map((id) => {
              const sp = s.speakers.find((x) => x.id === id);
              return (
                <option key={id} value={id}>
                  {names[id] || sp?.name || sp?.label}
                </option>
              );
            })}
          </select>
          <button onClick={() => void merge()} className="ml-auto rounded-full bg-ink px-4 py-1.5 font-medium text-bg">
            Zusammenlegen
          </button>
        </div>
      )}
      {sel.length === 1 && <p className="mt-3 text-xs text-ink-3">Noch mindestens eine weitere Stimme anhaken, um zusammenzulegen.</p>}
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
  const val = notes ?? ss.contextNotes;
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
      <h2 className="text-xl font-semibold">Kontext zur Folge</h2>
      <p className="mt-1 text-[13px] text-ink-2">
        Titel der Sendung, Link zur Webseite oder Shownotes, Namen der Hosts – Claude liest das, recherchiert ein kurzes Dossier und nutzt es für Gliederung, Namen der Sprecher und die Faktenprüfung. Kostet je
        Recherche ca. 5–10 Cent.
      </p>
      {ss.source === "demo" ? (
        <p className="mt-5 text-sm text-ink-3">In der Demo nicht verfügbar.</p>
      ) : (
        <>
          <textarea
            value={val}
            onChange={(e) => setNotes(e.target.value)}
            rows={5}
            placeholder={"z. B. Name der Sendung und Folge\nhttps://… (Webseite, Episodenseite oder Shownotes)\nHosts: …"}
            className="mt-4 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13px] leading-relaxed outline-none focus:border-accent"
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              disabled={busy || running || !val.trim()}
              onClick={() => void send(true)}
              className="inline-flex items-center gap-2 rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-bg disabled:opacity-40"
            >
              {running ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
              {running ? "Recherchiere …" : ss.contextDossier ? "Neu recherchieren" : "Recherchieren"}
            </button>
            <button
              disabled={busy || val === ss.contextNotes}
              onClick={() => void send(false)}
              className="rounded-full border border-line px-4 py-2 text-[13px] font-medium text-ink-2 hover:border-ink-3 disabled:opacity-40"
            >
              Nur Notizen speichern
            </button>
          </div>
          <p className="mt-2 text-xs text-ink-3">Manche Sender sperren das automatische Abrufen ihrer Seiten. Dann einfach den Text der Shownotes hier hineinkopieren – das funktioniert immer.</p>
          {ss.contextStatus === "error" && <p className="mt-2 text-xs text-bad">Die letzte Recherche ist fehlgeschlagen – bitte erneut versuchen.</p>}
        </>
      )}

      {ss.contextDossier && (
        <section className="mt-6 rounded-xl border border-line bg-surface p-4">
          <div className="mb-2 text-[11px] font-semibold tracking-wider text-ink-3 uppercase">Dossier</div>
          <Dossier text={ss.contextDossier} />
        </section>
      )}
      <p className="mt-4 text-xs text-ink-3">Gilt ab der nächsten Gliederung und Prüfung. Bereits Gegliedertes bleibt, wie es ist; einzelne Fakten kannst du mit „Erneut prüfen“ mit Kontext neu prüfen lassen.</p>
    </>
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
