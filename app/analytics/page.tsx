"use client";
import { ArrowLeft, Download, GitCompare, Loader2, Snowflake } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import type { AnalyticsFilter, analyticsOptions, analyticsReport } from "@/lib/analytics";
import { QUALITY_LABELS } from "@/lib/analytics-labels";

type Report = ReturnType<typeof analyticsReport>;
type Options = ReturnType<typeof analyticsOptions>;
type TestSet = { id: string; name: string; created_at: string; items: number; labels: number; criteria: { windowMinutes: number; sessionIds: string[] } };

const H3 = "text-[11px] font-semibold tracking-wide text-ink-3 uppercase";
const SELECT = "min-w-0 rounded-lg border border-line bg-bg px-2 py-1.5 text-[12px]";

const usd = (n: number | null | undefined, digits?: number) =>
  n === null || n === undefined ? "–" : `${n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: digits ?? (Math.abs(n) < 0.1 && n !== 0 ? 4 : 2) })} $`;
const pct = (n: number | null | undefined) => (n === null || n === undefined ? "–" : `${(n * 100).toLocaleString("de-DE", { maximumFractionDigits: 1 })} %`);
const num = (n: number | null | undefined, digits = 0) => (n === null || n === undefined ? "–" : n.toLocaleString("de-DE", { maximumFractionDigits: digits }));
const tok = (n: number | null | undefined) =>
  n === null || n === undefined ? "–" : n >= 1e6 ? `${(n / 1e6).toLocaleString("de-DE", { maximumFractionDigits: 1 })} Mio.` : n >= 1e3 ? `${Math.round(n / 1e3).toLocaleString("de-DE")} Tsd.` : String(Math.round(n));
const secs = (ms: number | null | undefined) => (ms === null || ms === undefined ? "–" : `${(ms / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })} s`);

const MODE_LABEL: Record<string, string> = { live: "Live", complete: "Komplett", follow: "Mitlaufend" };

type Range = "all" | "today" | "7" | "30" | "custom";

interface FilterState extends AnalyticsFilter {
  range: Range;
}

function toQuery(f: FilterState): string {
  const p = new URLSearchParams();
  const day = (offset: number) => new Date(Date.now() - offset * 86400_000).toISOString().slice(0, 10);
  const from = f.range === "today" ? day(0) : f.range === "7" ? day(6) : f.range === "30" ? day(29) : f.range === "custom" ? f.from : undefined;
  const to = f.range === "custom" ? f.to : undefined;
  if (from) p.set("from", from);
  if (to) p.set("to", to);
  for (const k of ["sessionId", "mode", "model", "route", "config", "version"] as const) if (f[k]) p.set(k, f[k]!);
  return p.toString();
}

function useReport(f: FilterState, withOptions: boolean) {
  const q = toQuery(f);
  const [data, setData] = useState<{ report: Report; options: Options | null } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setBusy(true);
    fetch(`/api/analytics?${q}${withOptions ? "" : "&options=0"}`)
      .then((r) => r.json())
      .then((x) => live && setData(x))
      .catch(() => {})
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [q, withOptions]);
  return { data, busy, query: q };
}

export default function AnalyticsPage() {
  const [a, setA] = useState<FilterState>({ range: "all" });
  const [b, setB] = useState<FilterState>({ range: "7" });
  const [compare, setCompare] = useState(false);
  const A = useReport(a, true);
  const B = useReport(compare ? b : a, false);
  const options = A.data?.options;
  const r = A.data?.report;
  const rb = compare ? B.data?.report : undefined;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 text-[13px] sm:px-6">
      <div className="mb-6 flex items-center gap-3">
        <a href="/" className="rounded-full p-2 text-ink-3 hover:bg-surface-2 hover:text-ink" title="Zurück">
          <ArrowLeft size={18} />
        </a>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">Auswertung</h1>
          <p className="text-ink-2">Kosten, Verbrauch und Qualitätssignale aller Folgen, normiert auf Gesprächsstunden und geprüfte Fakten.</p>
        </div>
        {(A.busy || B.busy) && <Loader2 size={16} className="ml-auto animate-spin text-ink-3" />}
      </div>

      {options && <Filters label={compare ? "A" : undefined} f={a} set={setA} options={options} />}
      {options && compare && <Filters label="B" f={b} set={setB} options={options} />}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setCompare(!compare)} aria-pressed={compare} className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] ${compare ? "border-accent text-ink" : "border-line text-ink-2 hover:text-ink"}`}>
          <GitCompare size={13} /> Zwei Zeiträume oder Konfigurationen vergleichen
        </button>
      </div>

      {!r ? (
        <Loader2 size={18} className="mt-8 animate-spin text-ink-3" />
      ) : (
        <>
          <Kpis r={r} rb={rb} />
          <Coverage r={r} />
          {rb && <CompareStages a={r} b={rb} />}
          <Stages r={r} />
          <Quality r={r} rb={rb} />
          <Models r={r} />
          <Sessions r={r} />
          <Days r={r} />
          <Exports query={A.query} />
          <TestSets options={options} />
        </>
      )}
    </div>
  );
}

function Filters({ label, f, set, options }: { label?: string; f: FilterState; set: (f: FilterState) => void; options: Options }) {
  const upd = (patch: Partial<FilterState>) => set({ ...f, ...patch });
  const sel = (key: keyof AnalyticsFilter, list: { value: string; calls: number }[], all: string, name: (v: string) => string = (v) => v) => (
    <select className={SELECT} value={f[key] ?? ""} onChange={(e) => upd({ [key]: e.target.value || undefined })} aria-label={all}>
      <option value="">{all}</option>
      {list.map((o) => (
        <option key={o.value} value={o.value}>
          {name(o.value)} ({o.calls})
        </option>
      ))}
    </select>
  );
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {label && <span className="grid size-6 place-items-center rounded-full bg-surface-2 text-[11px] font-semibold">{label}</span>}
      <select className={SELECT} value={f.range} onChange={(e) => upd({ range: e.target.value as Range })} aria-label="Zeitraum">
        <option value="all">Gesamter Zeitraum</option>
        <option value="today">Heute</option>
        <option value="7">Letzte 7 Tage</option>
        <option value="30">Letzte 30 Tage</option>
        <option value="custom">Eigener Zeitraum</option>
      </select>
      {f.range === "custom" && (
        <>
          <input type="date" className={SELECT} value={f.from ?? ""} onChange={(e) => upd({ from: e.target.value || undefined })} aria-label="Von" />
          <input type="date" className={SELECT} value={f.to ?? ""} onChange={(e) => upd({ to: e.target.value || undefined })} aria-label="Bis" />
        </>
      )}
      <select className={`${SELECT} max-w-56`} value={f.sessionId ?? ""} onChange={(e) => upd({ sessionId: e.target.value || undefined })} aria-label="Folge">
        <option value="">Alle Folgen</option>
        {options.sessions.map((s) => (
          <option key={s.id} value={s.id}>
            {s.title}
            {s.exists ? "" : " (gelöscht)"}
          </option>
        ))}
      </select>
      {sel("mode", options.modes, "Alle Modi", (v) => MODE_LABEL[v] ?? v)}
      {sel("model", options.models, "Alle Modelle")}
      {sel("route", options.routes, "Alle Wege")}
      {sel("config", options.configs, "Alle Konfigurationen")}
      {options.versions.length > 0 && sel("version", options.versions, "Alle Versionen")}
    </div>
  );
}

function Tile({ label, value, sub, b, better }: { label: string; value: string; sub?: string; b?: { value: string; delta: number | null }; better?: "lower" | "higher" }) {
  const good = b?.delta === null || b?.delta === undefined || !better ? null : better === "lower" ? b.delta < 0 : b.delta > 0;
  return (
    <div className="rounded-xl bg-surface p-3">
      <div className="text-[11px] text-ink-3">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-[11px] text-ink-3">{sub}</div>}
      {b && (
        <div className="mt-1 text-[11px] text-ink-2 tabular-nums">
          B: {b.value}
          {b.delta !== null && Number.isFinite(b.delta) && (
            <span className={good === null ? "" : good ? "text-ok" : "text-bad"}> ({b.delta > 0 ? "+" : ""}{(b.delta * 100).toLocaleString("de-DE", { maximumFractionDigits: 0 })} %)</span>
          )}
        </div>
      )}
    </div>
  );
}

const delta = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || b === null || b === undefined || a === 0 ? null : (b - a) / Math.abs(a));

function Kpis({ r, rb }: { r: Report; rb?: Report }) {
  const t = r.totals;
  const tiles: { label: string; get: (x: Report) => number | null; fmt: (n: number | null) => string; sub?: (x: Report) => string; better?: "lower" | "higher" }[] = [
    { label: "Listenpreis je Gesprächsstunde (Claude)", get: (x) => x.totals.claudeListPerHour, fmt: (n) => usd(n), sub: (x) => `${num(x.hours, 1)} Std. Gespräch`, better: "lower" },
    { label: "Bezahlt je Gesprächsstunde (alles)", get: (x) => x.totals.paidPerHour, fmt: (n) => usd(n), sub: (x) => `${usd(x.totals.paidUsd)} insgesamt`, better: "lower" },
    { label: "Listenpreis je geprüftem Fakt", get: (x) => x.totals.listPerCheckedFact, fmt: (n) => usd(n, 3), sub: (x) => `${num(x.totals.checkedFacts)} Fakten geprüft`, better: "lower" },
    { label: "Cache-Trefferquote", get: (x) => x.totals.cacheHitRate, fmt: pct, sub: () => "Anteil Cache-Read am Input", better: "higher" },
    { label: "Abo-Anteil (Aufrufe)", get: (x) => x.totals.aboShareCalls, fmt: pct, sub: (x) => `${num(x.totals.fallbackCalls)} mit API-Ausweichweg` },
    { label: "Fehlerquote", get: (x) => x.totals.errorRate, fmt: pct, sub: (x) => `${num(x.totals.errors)} von ${num(x.totals.calls)} Aufrufen`, better: "lower" },
    { label: "Ø Dauer je Aufruf", get: (x) => x.totals.avgMs, fmt: secs, sub: (x) => `Median ${secs(x.totals.medianMs)}`, better: "lower" },
    { label: "Kontrollgang-Korrekturen je Std.", get: (x) => x.quality.reviewCorrectionsPerHour, fmt: (n) => num(n, 1), sub: (x) => `${num(x.quality.reviewCorrections)} nachgetragen, umgehängt, zusammengeführt`, better: "lower" },
    { label: "Urteilswechsel bei Neuprüfung", get: (x) => x.quality.verdictChangeRate, fmt: pct, sub: (x) => `${num(x.quality.verdictChanges)} von ${num(x.quality.rechecksDone)} Neuprüfungen` },
    { label: "Fakten ohne Quelle", get: (x) => x.quality.withoutSourceRate, fmt: pct, sub: (x) => `${num(x.quality.factsWithoutSource)} ohne, ${num(x.quality.factsUnsupported)} unbelegt`, better: "lower" },
  ];
  return (
    <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {tiles.map((x) => (
        <Tile key={x.label} label={x.label} value={x.fmt(x.get(r))} sub={x.sub?.(r)} better={x.better} b={rb ? { value: x.fmt(x.get(rb)), delta: delta(x.get(r), x.get(rb)) } : undefined} />
      ))}
      {t.calls === 0 && <p className="col-span-full text-ink-3">In diesem Ausschnitt gibt es keine Aufrufe.</p>}
    </div>
  );
}

function Coverage({ r }: { r: Report }) {
  const t = r.totals;
  const unknown = t.claudeCalls - (r.byStage.filter((s) => s.stage !== "Transkription").reduce((n, s) => n + s.listKnownCalls, 0));
  return (
    <div className="mt-3 space-y-0.5 text-[11px] text-ink-3">
      <p>
        Listenpreis = was die Aufrufe über die API kosten würden, auch wenn das Abo zahlt (Preistabelle in lib/prices.ts). Bezahlt = tatsächlich abgerechnet (Abo 0 $); danach rechnet weiterhin die Kostenbremse.
      </p>
      {unknown > 0 && (
        <p>
          Für {num(unknown)} ältere Abo-Aufrufe ist der Listenpreis unbekannt: Vor dem Aufrufprotokoll wurden nur Token-Summen ohne Aufteilung gespeichert. Sie fehlen in den Listenpreis-Summen.
        </p>
      )}
      {t.legacyCalls > 0 && <p>{num(t.legacyCalls)} Aufrufe stammen aus der alten Verbrauchstabelle (ohne Dauer, Tokenarten und Bezug).</p>}
      {r.quality.attributable === false && <p>Mit Modell-, Weg-, Konfigurations- oder Versionsfilter zählen nur Qualitätsereignisse, die einem Aufruf zugeordnet sind (Nutzerkorrekturen fallen heraus).</p>}
      {r.logErrors.count > 0 && <p className="text-warn">Protokollfehler seit Serverstart: {r.logErrors.count} (zuletzt: {r.logErrors.last})</p>}
    </div>
  );
}

function Bar({ value, max }: { value: number; max: number }) {
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
      <span className="block h-full rounded-full bg-accent" style={{ width: `${max > 0 ? Math.max(1, (value / max) * 100) : 0}%` }} />
    </span>
  );
}

function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="mt-8">
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className={H3}>{title}</h2>
        {right && <span className="ml-auto text-[11px] text-ink-3">{right}</span>}
      </div>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

const TH = "px-2 py-1 text-left font-normal text-ink-3 whitespace-nowrap";
const TD = "px-2 py-1 tabular-nums whitespace-nowrap";

function Stages({ r }: { r: Report }) {
  const max = Math.max(...r.byStage.map((s) => s.listUsd ?? s.paidUsd), 0);
  const helpers = new Map<string, string>();
  for (const h of r.helperByStage as { stage: string; model: string; tokens: number }[]) helpers.set(h.stage, `${helpers.get(h.stage) ? helpers.get(h.stage) + ", " : ""}${h.model} ${tok(h.tokens)}`);
  return (
    <Section title="Je Stufe" right="Kosten je Stufe geteilt durch alle Gesprächsstunden des Ausschnitts">
      <table className="w-full min-w-[56rem] text-[12px]">
        <thead>
          <tr className="border-b border-line">
            {["Stufe", "Aufrufe", "Fehler", "Listenpreis", "", "Bezahlt", "Listenpreis/Std.", "Input", "Output", "Cache-Read", "Cache-Write", "Cache-Quote", "Suchen", "Abrufe", "Ø Dauer", "Hilfsmodelle"].map((h, i) => (
              <th key={i} className={TH}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {r.byStage.map((s) => (
            <tr key={s.stage} className="border-b border-line/60">
              <td className={TD}>{s.stage}</td>
              <td className={TD}>{num(s.calls)}</td>
              <td className={TD}>{s.errors ? `${num(s.errors)} (${pct(s.errorRate)})` : "–"}</td>
              <td className={TD} title={s.listKnownCalls < s.calls ? `Listenpreis nur für ${s.listKnownCalls} von ${s.calls} Aufrufen bekannt` : undefined}>
                {usd(s.listUsd)}{s.listKnownCalls < s.calls ? "*" : ""}
              </td>
              <td className="w-24 px-2"><Bar value={s.listUsd ?? s.paidUsd} max={max} /></td>
              <td className={TD}>{usd(s.paidUsd)}</td>
              <td className={TD}>{usd(s.listPerHour)}</td>
              <td className={TD}>{tok(s.input)}</td>
              <td className={TD}>{tok(s.output)}</td>
              <td className={TD}>{tok(s.cacheRead)}</td>
              <td className={TD}>{tok(s.cacheWrite)}</td>
              <td className={TD}>{pct(s.cacheHitRate)}</td>
              <td className={TD}>{num(s.searches)}</td>
              <td className={TD}>{num(s.fetches)}</td>
              <td className={TD}>{secs(s.avgMs)}</td>
              <td className={`${TD} text-ink-3`}>{helpers.get(s.stage) ?? "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-[11px] text-ink-3">* Listenpreis nur teilweise bekannt (ältere Abo-Aufrufe). Hilfsmodell = internes Modell der Claude-CLI im selben Aufruf (z. B. Haiku für WebFetch), keine eigene Prüfung.</p>
    </Section>
  );
}

function CompareStages({ a, b }: { a: Report; b: Report }) {
  const stages = [...new Set([...a.byStage, ...b.byStage].map((s) => s.stage))];
  const get = (r: Report, st: string) => r.byStage.find((s) => s.stage === st);
  return (
    <Section title="Vergleich A / B je Stufe">
      <table className="w-full min-w-[40rem] text-[12px]">
        <thead>
          <tr className="border-b border-line">
            {["Stufe", "Listenpreis/Std. A", "B", "Δ", "Aufrufe A", "B", "Ø Dauer A", "B", "Fehlerquote A", "B"].map((h, i) => (
              <th key={i} className={TH}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {stages.map((st) => {
            const x = get(a, st);
            const y = get(b, st);
            const d = delta(x?.listPerHour, y?.listPerHour);
            return (
              <tr key={st} className="border-b border-line/60">
                <td className={TD}>{st}</td>
                <td className={TD}>{usd(x?.listPerHour)}</td>
                <td className={TD}>{usd(y?.listPerHour)}</td>
                <td className={`${TD} ${d === null ? "" : d < 0 ? "text-ok" : "text-bad"}`}>{d === null ? "–" : `${d > 0 ? "+" : ""}${Math.round(d * 100)} %`}</td>
                <td className={TD}>{num(x?.calls)}</td>
                <td className={TD}>{num(y?.calls)}</td>
                <td className={TD}>{secs(x?.avgMs)}</td>
                <td className={TD}>{secs(y?.avgMs)}</td>
                <td className={TD}>{pct(x?.errorRate)}</td>
                <td className={TD}>{pct(y?.errorRate)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Section>
  );
}

function Quality({ r, rb }: { r: Report; rb?: Report }) {
  const keys = Object.keys(QUALITY_LABELS).filter((k) => r.quality.counts[k] || rb?.quality.counts[k]);
  return (
    <Section title="Qualitätssignale" right={`je Gesprächsstunde (${num(r.hours, 1)} Std.)`}>
      {keys.length ? (
        <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 gap-y-0.5 text-[12px] sm:max-w-xl">
          <span className={TH}>Ereignis</span>
          <span className={`${TH} text-right`}>Anzahl{rb ? " A / B" : ""}</span>
          <span className={`${TH} text-right`}>je Std.{rb ? " A / B" : ""}</span>
          {keys.map((k) => (
            <Fragment key={k}>
              <span className="px-2">{QUALITY_LABELS[k]}</span>
              <span className="px-2 text-right tabular-nums">{num(r.quality.counts[k])}{rb ? ` / ${num(rb.quality.counts[k])}` : ""}</span>
              <span className="px-2 text-right tabular-nums">{num(r.quality.perHour[k], 2)}{rb ? ` / ${num(rb.quality.perHour[k], 2)}` : ""}</span>
            </Fragment>
          ))}
        </div>
      ) : (
        <p className="text-ink-3">Noch keine Ereignisse. Sie werden ab jetzt bei Neuprüfungen, Kontrollgängen und Korrekturen protokolliert.</p>
      )}
    </Section>
  );
}

function Models({ r }: { r: Report }) {
  const rows = r.byModel as unknown as { model: string; role: string; via: string; service: string; calls: number; tokens: number; input: number | null; output: number | null; cacheRead: number | null; listUsd: number | null; paidUsd: number; cliCostUsd: number | null; minutes: number }[];
  return (
    <Section title="Je Modell und Weg">
      <table className="w-full min-w-[44rem] text-[12px]">
        <thead>
          <tr className="border-b border-line">
            {["Modell", "Rolle", "Weg", "Aufrufe", "Tokens", "Input", "Output", "Cache-Read", "Listenpreis", "Bezahlt", "CLI-Angabe"].map((h, i) => (
              <th key={i} className={TH}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((m, i) => (
            <tr key={i} className="border-b border-line/60">
              <td className={TD}>{m.model}</td>
              <td className={TD}>{m.service === "Deepgram" ? "Transkription" : m.role === "helper" ? "Hilfsmodell" : "Hauptmodell"}</td>
              <td className={TD}>{m.via || "–"}</td>
              <td className={TD}>{num(m.calls)}</td>
              <td className={TD}>{m.service === "Deepgram" ? `${num(m.minutes)} Min.` : tok(m.tokens)}</td>
              <td className={TD}>{tok(m.input)}</td>
              <td className={TD}>{tok(m.output)}</td>
              <td className={TD}>{tok(m.cacheRead)}</td>
              <td className={TD}>{usd(m.listUsd)}</td>
              <td className={TD}>{usd(m.paidUsd)}</td>
              <td className={TD}>{usd(m.cliCostUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

function Sessions({ r }: { r: Report }) {
  return (
    <Section title="Je Folge">
      <table className="w-full min-w-[48rem] text-[12px]">
        <thead>
          <tr className="border-b border-line">
            {["Folge", "Modus", "Gespräch", "Listenpreis", "Bezahlt", "Listenpreis/Std.", "Geprüft", "je Fakt", "Korrekturen/Std.", "Eigene Fakten", "Einwände", "Urteilswechsel"].map((h, i) => (
              <th key={i} className={TH}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {r.bySession.map((s) => (
            <tr key={s.id} className="border-b border-line/60">
              <td className="max-w-72 truncate px-2 py-1">
                {s.exists ? <a href={`/session/${s.id}`} className="hover:underline">{s.title}</a> : <span className="text-ink-3">{s.title} (gelöscht)</span>}
              </td>
              <td className={TD}>{MODE_LABEL[s.mode] ?? s.mode}</td>
              <td className={TD}>{num(s.hours * 60)} Min.</td>
              <td className={TD}>{usd(s.listUsd)}{s.listKnownCalls < s.calls ? "*" : ""}</td>
              <td className={TD}>{usd(s.paidUsd)}</td>
              <td className={TD}>{usd(s.listPerHour)}</td>
              <td className={TD}>{num(s.checkedFacts)}</td>
              <td className={TD}>{usd(s.listPerCheckedFact, 3)}</td>
              <td className={TD}>{num(s.correctionsPerHour, 1)}</td>
              <td className={TD}>{num(s.userClaims)}</td>
              <td className={TD}>{num(s.userNotes)}</td>
              <td className={TD}>{num(s.verdictChanges)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}

function Days({ r }: { r: Report }) {
  const days = r.byDay.slice(-30);
  const max = Math.max(...days.map((d) => d.listUsd), 0.01);
  if (days.length < 2) return null;
  return (
    <Section title="Listenpreis je Tag" right={`letzte ${days.length} Tage mit Aufrufen`}>
      <div className="flex h-24 items-end gap-0.5 border-b border-line">
        {days.map((d) => (
          <span key={d.day} title={`${new Date(d.day).toLocaleDateString("de-DE")}: Listenpreis ${usd(d.listUsd)}, bezahlt ${usd(d.paidUsd)}, ${d.calls} Aufrufe`} className="flex h-full min-w-0 flex-1 items-end">
            <span className="w-full rounded-t-[4px] bg-accent/80 hover:bg-accent" style={{ height: `${Math.max(1, (d.listUsd / max) * 100)}%` }} />
          </span>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-ink-3">
        <span>{new Date(days[0].day).toLocaleDateString("de-DE")}</span>
        <span>höchster Tag {usd(max)}</span>
        <span>{new Date(days[days.length - 1].day).toLocaleDateString("de-DE")}</span>
      </div>
    </Section>
  );
}

function Exports({ query }: { query: string }) {
  const kinds = [
    ["calls", "Aufrufe"],
    ["parts", "Aufrufteile je Modell"],
    ["events", "Ereignisse"],
    ["testsets", "Testmengen"],
    ["labels", "Musterlösungen"],
  ];
  return (
    <Section title="Rohdaten exportieren" right="mit den Filtern von A">
      <div className="flex flex-wrap gap-2 text-[12px]">
        {kinds.map(([k, label]) => (
          <span key={k} className="flex items-center gap-1 rounded-full border border-line px-3 py-1">
            <Download size={12} className="text-ink-3" />
            {label}
            <a className="text-accent hover:underline" href={`/api/analytics/export?kind=${k}&format=json&${query}`}>JSON</a>
            <a className="text-accent hover:underline" href={`/api/analytics/export?kind=${k}&format=csv&${query}`}>CSV</a>
          </span>
        ))}
      </div>
    </Section>
  );
}

function TestSets({ options }: { options?: Options | null }) {
  const [sets, setSets] = useState<TestSet[] | null>(null);
  const [name, setName] = useState("");
  const [count, setCount] = useState(5);
  const [minutes, setMinutes] = useState(10);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => fetch("/api/analytics/testsets").then((r) => r.json()).then((x) => setSets(x.sets)).catch(() => {});
  useEffect(() => {
    load();
  }, []);
  const available = useMemo(() => options?.sessions.filter((s) => s.exists).length ?? 0, [options]);
  async function freeze(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/analytics/testsets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, maxSessions: count, windowMinutes: minutes }) });
      const x = await res.json();
      if (!res.ok) throw new Error(x.error ?? "Fehlgeschlagen");
      setMsg(`Eingefroren: ${x.items.length} Ausschnitte aus ${new Set(x.items.map((i: { sessionId: string }) => i.sessionId)).size} Folgen.`);
      setName("");
      load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title="Testmenge" right="Grundlage für Musterlösungen und Vergleiche von Konfigurationen">
      <p className="mb-2 max-w-3xl text-[12px] text-ink-2">
        Wählt reproduzierbar Gesprächsausschnitte aus gespeicherten Folgen und kopiert Transkript und die damals erkannten Fakten. Spätere Änderungen an einer Folge verändern die Testmenge nicht. Musterlösungen (wahr/falsch, übersehen, Beiwerk …) gehen über /api/analytics/labels.
      </p>
      <form onSubmit={freeze} className="flex flex-wrap items-center gap-2 text-[12px]">
        <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, z. B. Basis Dezember" className={`${SELECT} w-56`} />
        <label className="flex items-center gap-1">
          Folgen <input type="number" min={1} max={Math.max(1, available)} value={count} onChange={(e) => setCount(Number(e.target.value))} className={`${SELECT} w-16`} />
        </label>
        <label className="flex items-center gap-1">
          Minuten je Ausschnitt <input type="number" min={1} max={120} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className={`${SELECT} w-16`} />
        </label>
        <button disabled={busy || !name.trim()} className="flex items-center gap-1.5 rounded-full bg-ink px-3 py-1.5 text-bg disabled:opacity-50">
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Snowflake size={13} />} Einfrieren
        </button>
        {msg && <span className="text-ink-2">{msg}</span>}
      </form>
      {sets && sets.length > 0 && (
        <table className="mt-3 w-full min-w-[32rem] text-[12px]">
          <thead>
            <tr className="border-b border-line">
              {["Name", "Angelegt", "Ausschnitte", "Minuten", "Labels"].map((h) => (
                <th key={h} className={TH}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sets.map((s) => (
              <tr key={s.id} className="border-b border-line/60">
                <td className={TD}>{s.name}</td>
                <td className={TD}>{new Date(s.created_at).toLocaleString("de-DE")}</td>
                <td className={TD}>{num(s.items)}</td>
                <td className={TD}>{num(s.criteria.windowMinutes)}</td>
                <td className={TD}>{num(s.labels)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}
