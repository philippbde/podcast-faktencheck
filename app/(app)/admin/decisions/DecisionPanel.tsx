"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card, PageHeader, Row, SectionTitle, Segmented } from "@/components/ui/controls";
import { models, tasks, type DecisionConfig, type Model, type Task } from "@/lib/decisions";

const groups: [string, Task[]][] = [
  ["Faktencheck", ["recheck", "evidence", "duplicates", "research", "verdict"]],
  ["Gliederung und Relevanz", ["type", "priority", "focus", "topic", "review"]],
  ["Gesprächskontext", ["speaker", "episode", "assessment"]],
];

export default function DecisionPanel({ initial, access }: { initial: DecisionConfig; access: Record<Model, string> }) {
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const busy = status === "saving";
  const count = Object.keys(draft.assignments).length;
  const dirty = draft.mode !== saved.mode || groups.some(([, ids]) => ids.some(id =>
    JSON.stringify(draft.assignments[id]) !== JSON.stringify(saved.assignments[id])));
  const invalid = groups.flatMap(([, ids]) => ids).find(id => {
    const target = draft.assignments[id];
    return target?.model === "ollama" && !/^[a-zA-Z0-9._:/-]{1,120}$/.test(target.localModel.trim());
  });
  const problem = invalid ? "Bitte prüfe den Modellnamen für „" + tasks[invalid][0] + "“."
    : draft.mode === "shadow" && !count ? "Wähle mindestens eine Aufgabe aus." : "";

  function assign(id: Task, model: Model | "", localModel = "") {
    const assignments = { ...draft.assignments };
    if (!model) delete assignments[id];
    else assignments[id] = model === "ollama" ? { model, localModel } : { model };
    update({ assignments });
  }

  function update(patch: Partial<DecisionConfig>) {
    setDraft({ ...draft, ...patch });
    setStatus("idle");
  }

  async function save() {
    setStatus("saving");
    try {
      const response = await fetch("/api/settings/decisions", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft),
      });
      if (!response.ok) throw new Error();
      const config: DecisionConfig = await response.json();
      setSaved(config);
      setDraft(config);
      setStatus("saved");
      router.refresh();
    } catch {
      setStatus("error");
    }
  }

  return (
    <div className="mx-auto max-w-[820px]">
      <PageHeader title="Entwurf für Einzelentscheidungen" subtitle="Wähle für jede Aufgabe ein eigenes Sprachmodell oder lass sie ausgeschaltet." />
      <p className="mb-5 rounded-xl bg-accent/10 px-4 py-3 text-[13px]">
        <strong>Nur Konfiguration.</strong> Der Service ist noch nicht angebunden. Auch im Schattenbetrieb bleiben alle Prüfungen unverändert und es entstehen keine zusätzlichen Modellaufrufe.
      </p>
      <fieldset disabled={busy} className="min-w-0">
        <Card>
          <Row stack title="Betriebsmodus" description={draft.mode === "off" ? "Deine Auswahl bleibt für später gespeichert." : "Geplant ist ein Vergleich mit dem bisherigen Ablauf, ohne dessen Ergebnisse zu ändern."}>
            <Segmented<DecisionConfig["mode"]> label="Betriebsmodus" value={draft.mode} onChange={mode => update({ mode })}
              options={[{ value: "off", label: "Aus" }, { value: "shadow", label: "Schattenbetrieb" }]} />
          </Row>
        </Card>
        {groups.map(([name, ids]) => (
          <section key={name}>
            <SectionTitle aside={ids.filter(id => draft.assignments[id]).length + " von " + ids.length}>{name}</SectionTitle>
            <Card>
              {ids.map(id => {
                const target = draft.assignments[id];
                const [title, description] = tasks[id];
                return (
                  <div className="card-row flex-wrap" key={id}>
                    <label className="min-w-0 flex-[1_1_260px]" htmlFor={id}>
                      <span className="block text-[13px] font-medium">{title}</span>
                      <span className="mt-0.5 block text-xs text-ink-2">{description}</span>
                    </label>
                    <div className="min-w-0 flex-[1_1_240px] space-y-1">
                      <select id={id} className="field" value={target?.model ?? ""}
                        onChange={e => assign(id, e.target.value as Model | "")}>
                        <option value="">Aus</option>
                        {Object.entries(models).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
                      </select>
                      {target?.model === "ollama" && (
                        <input className="field" aria-label={"Lokales Modell für " + title} placeholder="z. B. llama3.2:3b"
                          maxLength={120} value={target.localModel} aria-invalid={invalid === id}
                          onChange={e => assign(id, "ollama", e.target.value)} />
                      )}
                      {target && <p className="text-xs text-ink-2">{access[target.model]}</p>}
                    </div>
                  </div>
                );
              })}
            </Card>
          </section>
        ))}
      </fieldset>
      <div className="sticky bottom-0 mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-bg/95 py-4 backdrop-blur">
        <span role="status" className={"mr-auto text-[13px] " + (problem || status === "error" ? "text-bad" : "text-ink-2")}>
          {problem || (status === "error" ? "Speichern fehlgeschlagen. Bitte erneut versuchen." :
            status === "saved" ? "Gespeichert" : dirty ? "Ungespeicherte Änderungen" : count + " Aufgaben zugewiesen")}
        </span>
        <button className="btn btn-lg" disabled={busy || !dirty} onClick={() => update(saved)}>Verwerfen</button>
        <button className="btn btn-primary btn-lg" disabled={busy || !dirty || !!problem} onClick={save}>{busy ? "Speichere …" : "Speichern"}</button>
      </div>
    </div>
  );
}
