import { getSettings } from "@/lib/settings";
import { db } from "@/lib/db";
import { Card, PageHeader, SectionTitle } from "@/components/ui/controls";
import Controls from "./Controls";

export default function Page() {
  const d = db();
  const totals = d.prepare(`SELECT model, sid='' benchmark, count(*) n, sum(answer=expected) correct,
    sum(answer=1 AND expected=0) wrong, sum(answer IS NULL) missing, round(avg(ms)) duration,
    sum(usd) cost FROM comparisons GROUP BY model, benchmark ORDER BY benchmark DESC, model`).all();
  const examples = d.prepare("SELECT * FROM comparisons ORDER BY id DESC LIMIT 20").all();
  return <div className="mx-auto max-w-[900px]">
    <PageHeader title="Modellvergleich" subtitle="Erkennen die Modelle zwei Formulierungen derselben Aussage? Die Ergebnisse bleiben von der Folge getrennt." />
    <Controls initial={getSettings().shadow || null} />
    <SectionTitle>Gespeicherte Auswertung</SectionTitle>
    <Card className="overflow-auto p-4 text-xs">
      {!totals.length ? "Noch keine Vergleiche." : <table className="w-full whitespace-nowrap text-left">
        <thead><tr>{["Modell", "Quelle", "Richtig", "Falsche Treffer", "Ohne Antwort", "Ø Dauer", "Kosten ca."].map(h => <th className="p-2" key={h}>{h}</th>)}</tr></thead>
        <tbody>{totals.map((r,i) => <tr key={i} className="border-t border-line">
          <td className="p-2">{String(r.model)}</td><td>{r.benchmark ? "Test" : "Schatten"}</td>
          <td>{r.benchmark ? Number(r.correct) + " / " + r.n : "–"}</td><td>{r.benchmark ? Number(r.wrong) : "–"}</td>
          <td>{Number(r.missing)}</td><td>{r.duration == null ? "–" : r.duration + " ms"}</td>
          <td>{r.cost == null ? "–" : Number(r.cost).toFixed(6) + " $"}</td>
        </tr>)}</tbody>
      </table>}
    </Card>
    <SectionTitle>Letzte Vergleiche</SectionTitle>
    {examples.map(r => <Card key={String(r.id)} className="mb-2 p-4 text-[13px]">
      <div className="mb-2 text-xs text-ink-2">{String(r.model)} · {r.sid ? "Schattenbetrieb" : "Test"} · {r.answer == null ? r.ms == null ? "Ausstehend" : "Fehler" : r.answer ? "Dublette" : "Verschieden"}
        {r.expected != null && r.answer != null && (r.expected === r.answer ? " · richtig" : " · falsch")}</div>
      <p>{String(r.a)}</p><p>{String(r.b)}</p>
    </Card>)}
  </div>;
}
