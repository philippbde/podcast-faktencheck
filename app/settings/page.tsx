"use client";
import { ArrowLeft, Check, ExternalLink, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { CheckLevelPicker } from "@/components/CheckLevel";

interface Pub {
  anthropic: string | null;
  deepgram: string | null;
  autoCheckThreshold: number;
  checkQuality: "fast" | "thorough";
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
  const [sub, setSub] = useState(true);
  const [subAux, setSubAux] = useState(true);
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
        setSub(p.useSubscription);
        setSubAux(p.useSubscriptionAux);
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
        body: JSON.stringify({ anthropicKey, deepgramKey, checkQuality: quality, useSubscription: sub, useSubscriptionAux: subAux, subscriptionApiFallback: fallback }),
      });
      if (!res.ok) throw new Error("Die Einstellungen konnten nicht gespeichert werden. Bitte erneut versuchen.");
      const p: Pub = await res.json();
      setPub(p);
      setSub(p.useSubscription);
      setSubAux(p.useSubscriptionAux);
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
      <p className="mt-1 text-sm text-ink-2">Die Schlüssel bleiben auf diesem Mac (Datei data/settings.json) und werden nur an Anthropic bzw. Deepgram gesendet. Claude läuft standardmäßig über dein Abo, dafür braucht es keinen Anthropic-Key.</p>

      <form onSubmit={save} className="mt-8 space-y-6">
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <div className="rounded-xl border border-line bg-surface p-4">
          <label htmlFor="claude-mode" className="text-[13px] font-semibold">Claude-Modus für die ganze App</label>
          <select id="claude-mode" disabled={!pub || busy} value={sub === subAux ? (sub ? "subscription" : "api") : "mixed"}
            onChange={(e) => { const abo = e.target.value === "subscription"; setSub(abo); setSubAux(abo); setSaved(false); }}
            className="mt-2 block w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm">
            {sub !== subAux && <option value="mixed" disabled>Bisherige gemischte Einstellung</option>}
            <option value="subscription">Claude-Abo – alles über Claude Code</option>
            <option value="api">Anthropic-API – alles über API-Guthaben</option>
          </select>
          <p className="mt-2 text-xs text-ink-3">Gilt für Gliederung, Kontrollgänge, Übersicht, Sprecherzuordnung, Recherche und Faktenchecks. Das Abo kann langsamer sein und unterliegt deinen Abo-Limits. Nach dem Speichern gilt die Auswahl für neue Aufrufe; laufende Aufrufe laufen noch im bisherigen Modus zu Ende.</p>
          {(sub || subAux) && <label className="mt-3 flex cursor-pointer items-start gap-2 text-xs text-ink-2">
            <input type="checkbox" checked={fallback} onChange={(e) => setFallback(e.target.checked)} className="mt-0.5 accent-accent" />
            Bei Abo-Fehlern kostenpflichtig auf die API ausweichen
          </label>}
          {(sub || subAux) && !fallback && <p className="mt-1 text-xs text-ink-3">Bei einem Abo-Limit pausiert der betroffene Auftrag. Es wird kein API-Guthaben verwendet.</p>}
          {pub?.errors?.subscription && <p className="mt-2 text-xs text-bad">{pub.errors.subscription}</p>}
          {pub?.errors?.subscriptionAux && !pub?.errors?.subscription && <p className="mt-2 text-xs text-bad">{pub.errors.subscriptionAux}</p>}
        </div>

        <KeyField
          label="Anthropic-API-Key (optional im Abo-Modus)"
          status={pub?.anthropic}
          error={pub?.errors?.anthropic}
          value={anthropicKey}
          onChange={setA}
          placeholder="sk-ant-…"
          help={
            <>
              Unter <Ext href="https://console.anthropic.com/settings/keys">console.anthropic.com → API Keys</Ext> einen Schlüssel erstellen. Das ist ein eigenes Konto, getrennt vom
              Claude-Abo, und braucht etwas Guthaben (Billing). Nur nötig für den API-Modus oder den ausdrücklich aktivierten API-Ausweichweg.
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
          <label className="text-[13px] font-semibold">Gründlichkeit bei API-Abrechnung</label>
          <p className="mt-1 text-xs text-ink-2">Im Abo werden Aussagen mit Claude Opus gründlich geprüft. Die Auswahl unten gilt nur für den API-Modus und einen aktivierten API-Ausweichweg. Bei aktiver Kostenbremse verwendet die Prüfung in beiden Modi Sonnet.</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {(
              [
                ["fast", "Standard (Claude Sonnet)", "ca. 10 Cent pro geprüfter Aussage"],
                ["thorough", "Gründlich (Claude Opus)", "ca. 25 Cent pro Aussage, besser bei kniffligen Aussagen"],
              ] as const
            ).map(([k, label, hint]) => (
              <button
                key={k}
                type="button"
                disabled={!pub || busy || (sub && !fallback)}
                onClick={() => { setQ(k); setSaved(false); }}
                className={`rounded-xl border px-3.5 py-2.5 text-left disabled:opacity-50 ${quality === k ? "border-accent bg-accent/10" : "border-line bg-surface"}`}
              >
                <span className="block text-[13px] font-medium">{label}</span>
                <span className="block text-xs text-ink-3">{hint}</span>
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-ink-3">Über das Abo kostet das nichts extra. Die Preise gelten nur, wenn über den API-Key abgerechnet wird. Transkription (Deepgram) kostet unter 1 Cent pro Podcast-Minute.</p>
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
