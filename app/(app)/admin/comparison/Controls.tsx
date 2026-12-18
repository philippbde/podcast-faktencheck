"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card, SectionTitle } from "@/components/ui/controls";
import { candidates, cases, type Candidate, type Shadow } from "@/lib/comparison";

export default function Controls({ initial }: { initial: Shadow | null }) {
  const router = useRouter();
  const [model, choose] = useState<Candidate>(initial?.model ?? "ollama");
  const [percent, rate] = useState(initial?.percent ?? 10);
  const [limit, cap] = useState(initial?.limit ?? 5);
  const [busy, setBusy] = useState(false);
  const [message, show] = useState("");
  async function send(action: "test" | "enable" | "disable") {
    setBusy(true);
    show("");
    try {
      const res = await fetch("/api/comparison", { method: action === "test" ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(action === "disable" ? false :
          action === "test" ? { model, run: true } : { model, percent, limit, enabled: true }) });
      const data = await res.json();
      show(res.ok ? action === "test" ? "Test beendet." : "Gespeichert." : data.error);
    } catch { show("Vergleichsdienst nicht erreichbar."); }
    finally { setBusy(false); router.refresh(); }
  }
  return <fieldset disabled={busy}>
    <Card className="space-y-3 p-4 text-[13px]">
      <label>Vergleichsmodell<select className="field mt-1" value={model} onChange={e => choose(e.target.value as Candidate)}>
        {Object.entries(candidates).map(([m,label]) => <option value={m} key={m}>{label}</option>)}
      </select></label>
      <p>Cloud-Modelle erhalten beide Aussagen. API-Aufrufe kosten Guthaben, Claude nutzt dein Abo. Ollama nutzt das lokale Modell aus der KI-Steuerung.</p>
      <details><summary className="cursor-pointer text-accent">Sechs feste Testpaare mit Musterlösung anzeigen</summary>
        {cases.map(([a,b,yes],i) => <p key={i} className="mt-2">{a} / {b} · {yes ? "Dublette" : "Verschieden"}</p>)}</details>
      <button className="btn btn-primary" onClick={() => send("test")}>Test starten · 6 Aufrufe</button>
    </Card>
    <SectionTitle>Schattenbetrieb · {initial ? candidates[initial.model] + " · " + initial.percent + " % · max. " + initial.limit : "Aus"}</SectionTitle>
    <Card className="space-y-3 p-4 text-[13px]">
      <p>Stichprobe neuer Aussagen aller Folgen mit einer früheren Aussage im selben Unterthema vergleichen. Keine automatische Zusammenführung. Bei aktiver Kostenbremse pausiert der Vergleich.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Stichprobe (%)<input type="number" className="field" min={1} max={100} value={percent} onChange={e => rate(Number(e.target.value))} /></label>
        <label>Aufrufe pro Folge (1–50)<input type="number" className="field" min={1} max={50} value={limit} onChange={e => cap(Number(e.target.value))} /></label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary" onClick={() => send("enable")}>{initial ? "Änderungen übernehmen" : "Schattenbetrieb aktivieren"}</button>
        {initial && <button className="btn" onClick={() => send("disable")}>Deaktivieren</button>}
        <button className="btn" onClick={() => router.refresh()}>Aktualisieren</button>
      </div>
    </Card>
    <p role="status" className="mt-2 text-sm">{busy ? "Bitte warten …" : message}</p>
  </fieldset>;
}
