"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ChevronDown, Check, Loader2 } from "lucide-react";
import { Card, PageHeader, SectionTitle, Switch } from "@/components/ui/controls";
import { access, supported, type Profile, models, modelIds, stages, stageIds, standard, routingSchema, type Defaults, type Routing, type Rule, type Stage, type Target } from "@/lib/model-router";

const groups: [string, Stage[]][] = [
  ["Gespräch und Gliederung", ["Gliederung", "Kontrollgang", "Gewichtung", "Sprecherzuordnung"]],
  ["Recherche und Prüfung", ["Recherche", "Faktencheck"]],
  ["Redaktion", ["Einordnung", "Übersicht"]],
];
const labels: Partial<Record<Stage, string>> = { Kontrollgang: "Gliederungsprüfung", Recherche: "Kontextrecherche", Übersicht: "Folgenübersicht" };
const efforts = { auto: "Automatisch", low: "Niedrig", medium: "Mittel", high: "Hoch" };
const targetKey = (t: Target) => t.via + "/" + t.model;
const targets = modelIds.flatMap(model => (model.startsWith("claude") ? ["Abo", "API"] as const : [access(model)] as const).map(via => ({ via, model })));

export default function ModelPanel({ initial, defaults, hasKey, profiles }: { profiles: Profile[]; initial: Routing; defaults: Defaults; hasKey: boolean }) {
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [open, setOpen] = useState<Stage | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const count = Object.keys(draft.routes).length;
  const local = stageIds.filter(id => draft.routes[id]?.via === "Lokal").length;
  const paid = stageIds.filter(id => (draft.routes[id] ?? standard(id, defaults)).via === "API").length;
  const invalid = stageIds.find(id => {
    const r = draft.routes[id];
    return r && !routingSchema.safeParse({ ...draft, routes: { [id]: r } }).success;
  });
  const problem = !routingSchema.safeParse(draft).success && !invalid ? "Bitte prüfe den lokalen Modellnamen." : invalid ? (labels[invalid] ?? invalid) + " – prüfe Modellnamen, Limits und Kostenfreigabe." : error;

  function change(next: Routing) {
    setDraft(next);
    setError("");
    setMessage("");
  }

  function setRule(stage: Stage, rule?: Rule) {
    const routes = { ...draft.routes };
    if (rule) routes[stage] = rule;
    else delete routes[stage];
    change({ ...draft, routes });
  }

  async function save(profile = "", remove = false) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/settings/routing" + (profile ? "?profile=" + encodeURIComponent(profile) : ""), {
        method: remove ? "DELETE" : "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft),
      });
      const data = await response.json();
      if (!response.ok) return setError(data.error || "Speichern fehlgeschlagen.");
      if (profile) {
        setMessage(remove ? "Profil gelöscht" : "Profil gespeichert · Auf der Startseite auswählbar");
        setName("");
        router.refresh();
        return;
      }
      setSaved(data);
      change(data);
      setMessage("Gespeichert · Gilt für neue Aufträge");
      router.refresh();
    } catch {
      setError("Speichern fehlgeschlagen. Bitte erneut versuchen.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[920px]">
      <PageHeader title="KI-Steuerung" subtitle="Wähle für jede Aufgabe ein Modell und den Zugang. Laufende Aufträge behalten ihre bisherige Auswahl." />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
        <span className="rounded-full bg-accent/10 px-3 py-1 font-medium text-accent">{count} von {stageIds.length} individuell</span>
        <span>{stageIds.length - paid - local} über Abo · {paid} über API · {local} lokal</span>
        <Link href="/settings#claude" className="text-accent hover:underline sm:ml-auto">Claude-Zugang · {hasKey ? "API-Key hinterlegt" : "API-Key fehlt"} ↗</Link>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-ink-2">
        Standard folgt den Einstellungen für Zugang und Prüfqualität. API-Aufträge kosten Guthaben.
        Die Kostenbremse begrenzt Faktenchecks auf höchstens Sonnet und senkt den Prüfaufwand.
      </p>
      <fieldset disabled={busy} className="min-w-0">
        <SectionTitle>Profile für neue Folgen</SectionTitle>
        <Card className="space-y-3 p-4 text-[13px]">
          <div className="flex flex-wrap gap-2">
            <input aria-label="Profilname" className="field min-w-0 flex-1" placeholder="Neues Profil, z. B. Live" value={name} maxLength={64} onChange={e => setName(e.target.value)} />
            <button className="btn" disabled={!name.trim() || !routingSchema.safeParse(draft).success} onClick={() => save(name.trim())}>Als Profil sichern</button>
          </div>
          <p className="text-xs text-ink-2">Speichert die Auswahl samt aktuellem Standardzugang und Prüfqualität. Wähle das Profil beim Start einer Folge. Die globale Auswahl bleibt dabei unverändert.</p>
          {profiles.map(p => <div key={p.name} className="flex flex-wrap items-center gap-2">
            <strong className="mr-auto">{p.name}</strong>
            <button className="btn" onClick={() => change(p.routing)}>Zuordnungen laden</button>
            <button className="btn" onClick={() => window.confirm("Profil „" + p.name + "“ löschen? Bestehende Folgen behalten ihre Kopie.") && save(p.name, true)}>Löschen</button>
          </div>)}
        </Card>
        <SectionTitle>Weitere Anbieter und Regeln</SectionTitle>
        <Card className="space-y-3 p-4 text-[13px]">
          <p className="text-xs text-ink-2">Codex nutzt dein ChatGPT-Abo über <code>codex login</code> auf dem Server. Für Kontextrecherche und Faktencheck ist Claude erforderlich.</p>
          <p className="text-xs text-ink-2">Bei Google oder OpenAI gehen Transkript und Kontext der Aufgabe an diesen Anbieter. Nur für die API benötigst du GEMINI_API_KEY oder OPENAI_API_KEY in .env.local. Ollama läuft auf Port 11434 dieses Rechners.</p>
          <label className="block">Ollama-Modell<input className="field mt-1" placeholder="z. B. qwen3:8b" value={draft.localModel ?? ""} onChange={e => change({ ...draft, localModel: e.target.value || undefined })} /></label>
          <div className="flex items-center justify-between gap-3">Recht und Wissenschaft gründlich prüfen, außer bei aktiver Kostenbremse
            <Switch label="Fachfragen gründlich prüfen" checked={!!draft.specialist} onChange={v => change({ ...draft, specialist: v })} />
          </div>
          {draft.specialist && <label className="block">Modell für Fachfragen · gleicher Zugang wie beim Faktencheck
            <select className="field mt-1" value={draft.specialistModel ?? ""} onChange={e => change({ ...draft, specialistModel: (e.target.value || undefined) as Routing["specialistModel"] })}>
              <option value="">Modell beibehalten</option>
              {modelIds.filter(m => m.startsWith("claude-")).map(m => <option key={m} value={m}>{models[m]}</option>)}
            </select>
          </label>}
        </Card>
        {groups.map(([group, ids]) => (
          <section key={group}>
            <SectionTitle>{group}</SectionTitle>
            <Card>
              {ids.map(id => {
                const title = labels[id] ?? id;
                const base = standard(id, defaults);
                const custom = draft.routes[id];
                const rule = custom ?? base;
                const expanded = open === id;
                const fallback = custom ? rule.fallback : base.via === "Abo" && defaults.subscriptionApiFallback && hasKey
                  ? { model: base.model, via: "API" as const } : undefined;
                function update(patch: Partial<Rule>) {
                  const next = { ...rule, ...patch };
                  if (next.fallback && targetKey(next) === targetKey(next.fallback)) {
                    delete next.fallback;
                    delete next.allowPaidFallback;
                  }
                  setRule(id, next);
                }
                return (
                  <div key={id} className="card-row flex-col items-stretch gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-[1_1_210px]">
                        <div className="flex items-center gap-2 text-sm font-medium">{title}
                          {custom && <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[11px] text-accent">Individuell</span>}
                        </div>
                        <p className="mt-0.5 text-xs text-ink-2">{stages[id]}</p>
                        {fallback && <p className="mt-1 text-xs text-ink-2">Ersatz · {models[fallback.model]} über {fallback.via}</p>}
                      </div>
                      <div className="flex min-w-0 flex-[1_1_315px] items-center gap-2">
                        <select aria-label={title + " – Modell"} className="field min-w-0 flex-1" value={custom?.model ?? ""}
                          onChange={e => {
                            const model = e.target.value as Rule["model"];
                            if (!model) return setRule(id);
                            update({ model, via: model.startsWith("claude") && rule.model.startsWith("claude") ? rule.via : access(model),
                              effort: "auto", fallback: undefined, allowPaidFallback: undefined });
                          }}>
                          <option value="">Standard · {models[base.model]}</option>
                          {modelIds.filter(m => supported(id, m)).map(model => <option key={model} value={model}>{models[model]}</option>)}
                        </select>
                        <select aria-label={title + " – Zugang"} disabled={!rule.model.startsWith("claude")} className="field max-w-[80px]" value={rule.via}
                          onChange={e => update({ via: e.target.value as Rule["via"] })}>
                          {rule.via === "Lokal" && <option>Lokal</option>}<option>Abo</option><option>API</option>
                        </select>
                        <button className="btn" aria-label={title + " – Details"} aria-expanded={expanded} onClick={() => setOpen(expanded ? null : id)}>
                          <ChevronDown size={16} className={expanded ? "rotate-180" : ""} />
                        </button>
                      </div>
                    </div>
                    {expanded && (
                      <div className="rounded-xl bg-fill p-3 text-xs">
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                          <label>Denkaufwand
                            <select className="field mt-1" disabled={!rule.model.startsWith("claude") && rule.model !== "codex"} value={rule.effort} onChange={e => update({ effort: e.target.value as Rule["effort"] })}>
                              {Object.entries(efforts).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
                            </select>
                          </label>
                          <label>Zeitlimit je Versuch (15–900 s)
                            <input type="number" min={15} max={900} className="field mt-1" placeholder="Standard" value={rule.timeout ?? ""}
                              onChange={e => update({ timeout: e.target.value ? Number(e.target.value) : undefined })} />
                          </label>
                          {id === "Faktencheck" && <label>Suchbudget pro Versuch (1–12)
                            <input type="number" min={1} max={12} className="field mt-1" placeholder="Nach Prüfqualität" value={rule.searches ?? ""}
                              onChange={e => update({ searches: e.target.value ? Number(e.target.value) : undefined })} />
                            <span className="mt-1 block text-ink-2">Begrenzt das normale Budget. Im Abo eine Vorgabe an Claude.</span>
                          </label>}
                          <label>Ersatz bei Fehler
                            <select className="field mt-1" value={fallback ? targetKey(fallback) : ""} onChange={e => update({
                              fallback: targets.find(t => targetKey(t) === e.target.value), allowPaidFallback: undefined,
                            })}>
                              <option value="">Kein Ersatz</option>
                              {targets.filter(t => supported(id,t.model) && targetKey(t) !== targetKey(rule)).map(t =>
                                <option key={targetKey(t)} value={targetKey(t)}>{models[t.model]} · {t.via}</option>)}
                            </select>
                          </label>
                        </div>
                        {custom && fallback?.via === "API" && <div className="mt-3 flex items-center justify-between gap-3">
                          Kostenpflichtigen Ersatz über die API erlauben
                          <Switch label={title + " – kostenpflichtigen Ersatz erlauben"} checked={!!rule.allowPaidFallback}
                            onChange={v => update({ allowPaidFallback: v || undefined })} />
                        </div>}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-ink-2">
                          <span>{custom ? "Eigene Vorgaben ersetzen auch den globalen Ausweichweg." : "Eine Änderung legt eine eigene Zuordnung an."}</span>
                          {custom && <button className="text-accent" onClick={() => setRule(id)}>Standard wiederherstellen</button>}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </Card>
          </section>
        ))}
      </fieldset>
      <p className="my-5 text-xs text-ink-2">
        <Link className="text-accent" href="/settings#transkription">Transkription mit Deepgram ↗</Link> · <Link className="text-accent" href="/admin/decisions">Entwurf für Einzelentscheidungen (inaktiv) ↗</Link>
      </p>
      <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-bg/95 py-4 backdrop-blur">
        <span role="status" className={"mr-auto text-[13px] " + (problem ? "text-bad" : "text-ink-2")}>
          {problem || message || (dirty ? "Ungespeicherte Änderungen" : "Globale KI-Steuerung")}
        </span>
        <button className="btn btn-lg" disabled={busy || !dirty} onClick={() => change(saved)}>Verwerfen</button>
        <button className="btn btn-primary btn-lg" disabled={busy || !dirty || !routingSchema.safeParse(draft).success} onClick={() => save()}>
          {busy ? <Loader2 className="animate-spin" size={14} /> : message && <Check size={14} />} Speichern
        </button>
      </div>
    </div>
  );
}
