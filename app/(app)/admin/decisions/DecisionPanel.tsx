"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, PageHeader, SectionTitle, Segmented } from "@/components/ui/controls";
import type { ControlState } from "@/lib/decision-control";
import type { decisionReport, TaskReport } from "@/lib/decide";
import { DAILY_LIMIT_USD, taskIds, tasks, type DecisionConfig, type DecisionMode, type Task } from "@/lib/decisions";

type Report = ReturnType<typeof decisionReport>;
const number = (n: number, digits = 0) => n.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const cents = (usd: number) => `${number(usd * 100, 2)} US-Cent`;
const seconds = (ms: number | null) => ms === null ? "–" : `${number(ms / 1000, 1)} s`;
const percent = (share: number) => `${number(share * 100)} %`;

function Figures({ task, r }: { task: Task; r: TaskReport }) {
  if (!r.calls) return <p className="text-xs text-ink-3">Noch keine Antworten</p>;
  const items = [
    ["Antworten", number(r.answers)],
    ["Kosten", cents(r.usd)],
    ["Antwortzeit", `${seconds(r.medianMs)}, langsamste 5 % ab ${seconds(r.slowMs)}`],
    ["Ausfälle", `${number(r.failed)} von ${number(r.calls)}`],
  ];
  return (
    <>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
        {items.map(([label, value]) => <div key={label} className="flex gap-1"><dt className="text-ink-3">{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <p className="mt-1 text-xs text-ink-2">Anders gelaufen: {number(r.would)} {tasks[task].effect}.{r.note ? ` ${r.note}.` : ""}</p>
    </>
  );
}

export default function DecisionPanel({ initial, hasKey, report, control }: {
  initial: DecisionConfig; hasKey: boolean; report: Report; control: { last: ControlState | null; due: boolean };
}) {
  const router = useRouter();
  const [config, setConfig] = useState(initial);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function change(task: Task, mode: DecisionMode) {
    const before = config;
    const next = { ...config, [task]: mode };
    setConfig(next);
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch("/api/settings/decisions", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setConfig(body);
      setStatus("Gespeichert");
      router.refresh();
    } catch (e) {
      setConfig(before);
      setStatus(e instanceof Error && e.message ? e.message : "Speichern fehlgeschlagen. Bitte erneut versuchen.");
    } finally {
      setBusy(false);
    }
  }

  const lowered = control.last?.lowered.filter(t => config[t] === "observe") ?? [];
  return (
    <div className="mx-auto max-w-[820px]">
      <PageHeader title="Decisions" subtitle="GPT-6 Luna beantwortet kurze Ja/Nein-Fragen und steuert damit Auswahl und Aufwand. Urteile und Texte schreibt weiter Claude." />
      {!hasKey && <p className="mb-4 rounded-xl bg-warn/10 px-4 py-3 text-[13px]">
        Zum Einschalten fehlt ein OpenAI-Key. Du kannst ihn in den <Link className="text-accent" href="/settings#openai">Einstellungen</Link> eintragen.
      </p>}
      {lowered.length > 0 && <p role="alert" className="mb-4 rounded-xl bg-warn/10 px-4 py-3 text-[13px]">
        Beim Kontrolltest lagen die Antworten deutlich öfter daneben als im Messlauf. Wieder auf „Beobachten“: {lowered.map(t => tasks[t].title).join(", ")}.
      </p>}
      <p className="mb-4 rounded-xl bg-accent/10 px-4 py-3 text-[13px]">
        <strong>„Aktiv“ ist derzeit für keine Aufgabe zu empfehlen.</strong> Vier Aufgaben haben im Messlauf ihr Ziel verfehlt, drei sind noch nicht gemessen. „Beobachten“ sammelt Antworten, ohne etwas zu ändern.
      </p>
      <Card>
        {taskIds.map(task => (
          <div className="card-row flex-wrap items-start" key={task}>
            <div className="min-w-0 flex-[1_1_300px]">
              <h2 className="text-[13px] font-medium">{tasks[task].title}</h2>
              <p className="mt-0.5 mb-1.5 text-xs text-ink-2">{tasks[task].description}</p>
              <p className={`mb-1.5 text-xs ${tasks[task].passed === false ? "text-warn" : "text-ink-2"}`}>{tasks[task].measured ? `Messlauf vom 22.12.2026: ${tasks[task].measured}.` : "Noch nicht gemessen, zuerst beobachten."}</p>
              <Figures task={task} r={report.tasks[task]} />
            </div>
            <fieldset disabled={busy || !hasKey} className="min-w-0 disabled:opacity-50">
              <Segmented<DecisionMode> label={`Zustand: ${tasks[task].title}`} value={config[task]} onChange={mode => change(task, mode)}
                options={[{ value: "off", label: "Aus" }, { value: "observe", label: "Beobachten" }, { value: "on", label: "Aktiv" }]} />
            </fieldset>
          </div>
        ))}
      </Card>
      <p role="status" className="mt-2 min-h-5 text-[13px] text-ink-2">{status}</p>
      <SectionTitle>Betrieb</SectionTitle>
      <Card className="space-y-1.5 p-4 text-[13px]">
        <p>Heute verbraucht: {cents(report.spentToday)} von höchstens {cents(DAILY_LIMIT_USD)}. Danach läuft die App bis Mitternacht ohne Decisions weiter.</p>
        <p>Grundlage der Zahlen: {number(report.hours, 1)} Gesprächsstunden.</p>
        {report.sample.checked > 0 && <p>Stichprobe aus ausgelassenen Aussagen: {number(report.sample.checked)} geprüft, davon {number(report.sample.problems)} mit Problemen.</p>}
        {report.pausedUntil && <p>Nach mehreren Fehlern pausiert bis {new Date(report.pausedUntil).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })} Uhr.</p>}
        {control.last && <p>Letzter Kontrolltest am {new Date(control.last.at).toLocaleDateString("de-DE")}: {taskIds.filter(t => control.last!.accuracy[t] !== undefined)
          .map(t => `${tasks[t].title} ${percent(control.last!.accuracy[t]!)}`).join(", ")} richtig.{control.due ? " Der nächste läuft bei der nächsten Folge mit." : ""}</p>}
        <p className="text-ink-2">An OpenAI gehen dafür Aussagen, Zitate, Belegstellen, Einordnungen und die Beschreibung des Gesprächsstils, bei „Themensprung“ und „Gliederungsprüfung bei Bedarf“ auch die Gliederung und das laufende Transkript. Folgentitel und die Sprecherliste werden nicht mitgeschickt, Namen können aber in den Texten vorkommen.</p>
      </Card>
    </div>
  );
}
