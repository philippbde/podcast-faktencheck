"use client";
import { ArrowLeft, Check, ExternalLink, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { CheckLevelPicker } from "@/components/CheckLevel";

type Provider = "anthropic" | "claude-cli" | "opencode";

interface Pub {
  anthropic: string | null;
  deepgram: string | null;
  autoCheckThreshold: number;
  checkQuality: "fast" | "thorough";
  llmProvider: Provider;
  llmProviderAux: Provider;
  opencodeModel: string;
  opencodeAuxModel: string;
  opencodeModels: { id: string; label: string }[];
  useSubscription: boolean;
  useSubscriptionAux: boolean;
  subscriptionApiFallback: boolean;
  errors?: Record<string, string>;
}

export default function SettingsPage() {
  const [pub, setPub] = useState<Pub | null>(null);
  const [anthropicKey, setA] = useState("");
  const [deepgramKey, setD] = useState("");
  const [levelMsg, setLevelMsg] = useState("");
  const [quality, setQ] = useState<"fast" | "thorough">("fast");
  const [prov, setProv] = useState<Provider>("claude-cli");
  const [provAux, setProvAux] = useState<Provider>("claude-cli");
  const [freeModel, setFreeModel] = useState("opencode/deepseek-v4.1-flash-free");
  const [freeAuxModel, setFreeAuxModel] = useState("opencode/deepseek-v4.1-flash-free");
  const [fallback, setFallback] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => {
        if (!r.ok) throw new Error("Die Einstellungen konnten nicht geladen werden. Bitte lade die Seite erneut.");
        return r.json();
      })
      .then((p: Pub) => {
        setPub(p);
        setQ(p.checkQuality);
        setProv(p.llmProvider);
        setProvAux(p.llmProviderAux);
        setFreeModel(p.opencodeModel);
        setFreeAuxModel(p.opencodeAuxModel);
        setFallback(p.subscriptionApiFallback);
      })
      .catch(() => setError("Die Einstellungen konnten nicht geladen werden. Bitte lade die Seite erneut."));
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ anthropicKey, deepgramKey, checkQuality: quality, llmProvider: prov, llmProviderAux: provAux, opencodeModel: freeModel, opencodeAuxModel: freeAuxModel, useSubscription: prov === "claude-cli", useSubscriptionAux: provAux === "claude-cli", subscriptionApiFallback: fallback }),
      });
      if (!res.ok) throw new Error("Die Einstellungen konnten nicht gespeichert werden. Bitte erneut versuchen.");
      const p: Pub = await res.json();
      setPub(p);
      setProv(p.llmProvider);
      setProvAux(p.llmProviderAux);
      setFreeModel(p.opencodeModel);
      setFreeAuxModel(p.opencodeAuxModel);
      setFallback(p.subscriptionApiFallback);
      if (!p.errors?.anthropic) setA("");
      if (!p.errors?.deepgram) setD("");
      setSaved(!Object.keys(p.errors ?? {}).length);
    } catch {
      setError("Die Einstellungen konnten nicht gespeichert werden. Bitte erneut versuchen.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6 sm:py-16">
      <a href="/" className="mb-8 inline-flex items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink">
        <ArrowLeft size={14} /> Zurück
      </a>
      <h1 className="text-2xl font-semibold">Einstellungen</h1>
      <a href="/onboarding" className="mt-2 inline-block text-sm text-accent underline">Erste Schritte: Hilfe zur Einrichtung</a>
      <p className="mt-1 text-sm text-ink-2">Die Schlüssel bleiben auf diesem Mac (Datei data/settings.json) und werden nur an Anthropic bzw. Deepgram gesendet. Alternativ läuft die KI über dein Claude-Abo oder kostenlos über OpenCode – ganz ohne Anthropic-Key. Deepgram für die Transkription bleibt davon unberührt.</p>

      <form onSubmit={save} className="mt-8 space-y-6">
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <div className="rounded-xl border border-line bg-surface p-4">
          <label htmlFor="claude-mode" className="text-[13px] font-semibold">KI-Modus für die ganze App</label>
          <select id="claude-mode" disabled={!pub || busy} value={prov === provAux ? prov : "mixed"}
            onChange={(e) => { const next = e.target.value as Provider; setProv(next); setProvAux(next); setSaved(false); }}
            className="mt-2 block w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm">
            {prov !== provAux && <option value="mixed" disabled>Gemischte Einstellung (Faktencheck und Gliederung laufen getrennt)</option>}
            <option value="claude-cli">Claude-Abo – alles über Claude Code</option>
            <option value="api">Anthropic-API – alles über API-Guthaben</option>
            <option value="opencode">Kostenlos – über OpenCode (freie Modelle, ohne Key)</option>
          </select>
          <p className="mt-2 text-xs text-ink-3">Gilt für Gliederung, Kontrollgänge, Übersicht, Sprecherzuordnung, Recherche und Faktenchecks. Das Abo kann langsamer sein und unterliegt deinen Abo-Limits; die kostenlosen OpenCode-Modelle haben ein eigenes Kontingent und liefern schwächere Ergebnisse. Nach dem Speichern gilt die Auswahl für neue Aufrufe; laufende Aufrufe laufen noch im bisherigen Modus zu Ende.</p>
          {(prov !== "anthropic" || provAux !== "anthropic") && <label className="mt-3 flex cursor-pointer items-start gap-2 text-xs text-ink-2">
            <input type="checkbox" checked={fallback} onChange={(e) => setFallback(e.target.checked)} className="mt-0.5 accent-accent" />
            Bei Fehlern im Abo-/Free-Modus kostenpflichtig auf die API ausweichen
          </label>}
          {(prov !== "anthropic" || provAux !== "anthropic") && !fallback && <p className="mt-1 text-xs text-ink-3">Bei einem Limit pausiert der betroffene Auftrag beziehungsweise meldet den Fehler. Es wird kein API-Guthaben verwendet.</p>}
          {pub?.errors?.subscription && <p className="mt-2 text-xs text-bad">{pub.errors.subscription}</p>}
          {pub?.errors?.subscriptionAux && !pub?.errors?.subscription && <p className="mt-2 text-xs text-bad">{pub.errors.subscriptionAux}</p>}
          {(prov === "opencode" || provAux === "opencode") && (
            <div className="mt-4 space-y-3 border-t border-line pt-3">
              <p className="text-xs text-ink-2">Kostenlose OpenCode-Modelle brauchen die lokal installierte OpenCode-CLI und keinen Schlüssel. Für die Recherche nutzt der Faktencheck das Web über die Suchmaschine – Ergebnisse fallen ohne geöffnete Quelle als „unbelegt“ durch. Transkription (Deepgram) ist ausgenommen und bleibt kostenpflichtig.</p>
              {prov === "opencode" && (
                <div>
                  <label htmlFor="free-model" className="text-xs font-semibold">Free-Modell für Faktenchecks</label>
                  <select id="free-model" disabled={!pub || busy} value={freeModel} onChange={(e) => { setFreeModel(e.target.value); setSaved(false); }}
                    className="mt-1 block w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm">
                    {(pub?.opencodeModels ?? []).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                  {pub?.errors?.opencodeModel && <p className="mt-1 text-xs text-bad">{pub.errors.opencodeModel}</p>}
                </div>
              )}
              {provAux === "opencode" && (
                <div>
                  <label htmlFor="free-aux-model" className="text-xs font-semibold">Free-Modell für Gliederung, Übersicht &amp; Co.</label>
                  <select id="free-aux-model" disabled={!pub || busy} value={freeAuxModel} onChange={(e) => { setFreeAuxModel(e.target.value); setSaved(false); }}
                    className="mt-1 block w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm">
                    {(pub?.opencodeModels ?? []).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                  {pub?.errors?.opencodeAuxModel && <p className="mt-1 text-xs text-bad">{pub.errors.opencodeAuxModel}</p>}
                </div>
              )}
              <p className="text-xs text-ink-3">Die Auswahl oben setzt beide Bereiche gleich. Für eine gemischte Einstellung (zum Beispiel Free nur für die Gliederung, Claude für die Faktenchecks) die Datei <code>data/settings.json</code> von Hand anpassen: <code>llmProviderAux</code> und <code>opencodeAuxModel</code>.</p>
            </div>
          )}
        </div>

        <KeyField
          label="Anthropic-API-Key (optional im Abo-/Free-Modus)"
          status={pub?.anthropic}
          error={pub?.errors?.anthropic}
          value={anthropicKey}
          onChange={setA}
          placeholder="sk-ant-…"
          help={
            <>
              Unter <Ext href="https://console.anthropic.com/settings/keys">console.anthropic.com → API Keys</Ext> einen Schlüssel erstellen. Das ist ein eigenes Konto, getrennt vom
              Claude-Abo, und braucht etwas Guthaben (Billing). Nur nötig für den API-Modus oder den ausdrücklich aktivierten API-Ausweichweg. Im Free-Modus brauchst du keinen Schlüssel.
            </>
          }
        />
        <KeyField
          label="Deepgram – Transkription mit Sprechererkennung"
          status={pub?.deepgram}
          error={pub?.errors?.deepgram}
          value={deepgramKey}
          onChange={setD}
          placeholder="Deepgram API Key"
          help={
            <>
              Kostenlos registrieren auf <Ext href="https://console.deepgram.com/signup">console.deepgram.com</Ext> (mit Startguthaben), dann unter „API Keys“ einen Schlüssel
              anlegen.
            </>
          }
        />

        <div>
          <label className="text-[13px] font-semibold">Automatisch prüfen</label>
          <p className="mb-2 text-xs text-ink-3">Was nicht automatisch geprüft wird, prüfst du per Klick. Wird sofort gespeichert – auch während einer laufenden Folge.</p>
          <CheckLevelPicker onSaved={setLevelMsg} />
          {levelMsg && <p className="mt-1.5 text-xs text-ok">{levelMsg}</p>}
        </div>

        <div>
          <label className="text-[13px] font-semibold">Gründlichkeit der Faktenchecks</label>
          <p className="mt-1 text-xs text-ink-2">Die Auswahl gilt für Abo und API. Bei aktiver Kostenbremse prüft Sonnet.</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {(
              [
                ["fast", "Standard (Claude Sonnet)", "Gezielte Recherche, mehr Aufwand bei Gruppen, Einwänden und Fachfragen"],
                ["thorough", "Gründlich (Claude Opus)", "Höherer Denkaufwand und mehr Spielraum für die Quellensuche"],
              ] as const
            ).map(([k, label, hint]) => (
              <button
                key={k}
                type="button"
                disabled={!pub || busy}
                onClick={() => { setQ(k); setSaved(false); }}
                className={`rounded-xl border px-3.5 py-2.5 text-left disabled:opacity-50 ${quality === k ? "border-accent bg-accent/10" : "border-line bg-surface"}`}
              >
                <span className="block text-[13px] font-medium">{label}</span>
                <span className="block text-xs text-ink-3">{hint}</span>
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-ink-3">Im Abo zählt jede Prüfung zum Nutzungslimit. Über die API fallen Kosten für Tokens und Websuchen an. Im Free-Modus zählt das Kontingent der kostenlosen OpenCode-Modelle; die Gründlichkeit entscheidet dort das gewählte Modell. Transkription (Deepgram) kostet unter 1 Cent pro Podcast-Minute und ist vom Free-Modus ausgenommen.</p>
        </div>

        <button disabled={busy || !pub} className="inline-flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-[13px] font-medium text-bg disabled:opacity-50">
          {busy ? <Loader2 size={14} className="animate-spin" /> : saved ? <Check size={14} /> : null}
          {busy ? "Speichere …" : saved ? "Gespeichert" : "Speichern"}
        </button>
      </form>
    </div>
  );
}

function KeyField(p: { label: string; status?: string | null; error?: string; value: string; onChange: (v: string) => void; placeholder: string; help: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label className="text-[13px] font-semibold">{p.label}</label>
        {p.status ? (
          <span className="flex items-center gap-1 text-xs text-ok">
            <Check size={12} /> hinterlegt ({p.status})
          </span>
        ) : (
          <span className="text-xs text-ink-3">fehlt</span>
        )}
      </div>
      <input
        type="password"
        autoComplete="off"
        value={p.value}
        onChange={(e) => p.onChange(e.target.value)}
        placeholder={p.status ? "Neuen Schlüssel einfügen, um ihn zu ersetzen" : p.placeholder}
        className="mt-2 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 font-mono text-[13px] outline-none focus:border-accent"
      />
      {p.error && <p className="mt-1.5 text-xs text-bad">{p.error}</p>}
      <p className="mt-1.5 text-xs text-ink-3">{p.help}</p>
    </div>
  );
}

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent underline">
      {children}
      <ExternalLink size={10} />
    </a>
  );
}
