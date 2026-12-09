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
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => r.json())
      .then((p: Pub) => {
        setPub(p);
        setQ(p.checkQuality);
        setSub(p.useSubscription);
        setSubAux(p.useSubscriptionAux);
      });
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setSaved(false);
    const res = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anthropicKey, deepgramKey, checkQuality: quality, useSubscription: sub, useSubscriptionAux: subAux }),
    });
    const p: Pub = await res.json();
    setPub(p);
    setSub(p.useSubscription);
    setSubAux(p.useSubscriptionAux);
    setBusy(false);
    if (!p.errors?.anthropic) setA("");
    if (!p.errors?.deepgram) setD("");
    setSaved(!Object.keys(p.errors ?? {}).length);
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6 sm:py-16">
      <a href="/" className="mb-8 inline-flex items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink">
        <ArrowLeft size={14} /> Zurück
      </a>
      <h1 className="text-2xl font-semibold">Einstellungen</h1>
      <p className="mt-1 text-sm text-ink-2">Die Schlüssel bleiben auf diesem Mac (Datei data/settings.json) und werden nur an Anthropic bzw. Deepgram gesendet. Claude läuft standardmäßig über dein Abo, dafür braucht es keinen Anthropic-Key.</p>

      <form onSubmit={save} className="mt-8 space-y-6">
        <KeyField
          label="Anthropic-API-Key (für API-Modus und Ausweichweg)"
          status={pub?.anthropic}
          error={pub?.errors?.anthropic}
          value={anthropicKey}
          onChange={setA}
          placeholder="sk-ant-…"
          help={
            <>
              Unter <Ext href="https://console.anthropic.com/settings/keys">console.anthropic.com → API Keys</Ext> einen Schlüssel erstellen. Das ist ein eigenes Konto, getrennt vom
              Claude-Abo, und braucht etwas Guthaben (Billing). Nur nötig, wenn das Abo aus ist oder sein Limit erreicht hat.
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
          <label className="text-[13px] font-semibold">Gründlichkeit der Prüfung</label>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {(
              [
                ["fast", "Standard (Claude Sonnet)", "ca. 10 Cent pro geprüftem Fakt"],
                ["thorough", "Gründlich (Claude Opus)", "ca. 25 Cent pro Fakt, besser bei kniffligen Aussagen"],
              ] as const
            ).map(([k, label, hint]) => (
              <button
                key={k}
                type="button"
                onClick={() => setQ(k)}
                className={`rounded-xl border px-3.5 py-2.5 text-left ${quality === k ? "border-accent bg-accent/10" : "border-line bg-surface"}`}
              >
                <span className="block text-[13px] font-medium">{label}</span>
                <span className="block text-xs text-ink-3">{hint}</span>
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-ink-3">Über das Abo kostet das nichts extra. Die Preise gelten nur, wenn über den API-Key abgerechnet wird. Transkription (Deepgram) kostet unter 1 Cent pro Podcast-Minute.</p>
        </div>

        <div>
          <label className="flex cursor-pointer items-start gap-3">
            <input type="checkbox" checked={sub} onChange={(e) => setSub(e.target.checked)} className="mt-0.5 size-4 accent-accent" />
            <span>
              <span className="block text-[13px] font-semibold">Faktenchecks über das Claude-Abo</span>
              <span className="block text-xs text-ink-3">
                Faktenchecks laufen über Claude Code auf diesem Mac und zählen gegen die Limits deines Abos statt gegen das API-Guthaben. Ist
                ein API-Key hinterlegt, springt die App bei erreichtem Abo-Limit automatisch auf die API um.
              </span>
            </span>
          </label>
          {pub?.errors?.subscription && <p className="mt-1.5 text-xs text-bad">{pub.errors.subscription}</p>}
        </div>

        <div>
          <label className="flex cursor-pointer items-start gap-3">
            <input type="checkbox" checked={subAux} onChange={(e) => setSubAux(e.target.checked)} className="mt-0.5 size-4 accent-accent" />
            <span>
              <span className="block text-[13px] font-semibold">Gliederung und Kontextrecherche über das Claude-Abo</span>
              <span className="block text-xs text-ink-3">Ausgeschaltet: Gliederung, Sprecherzuordnung und Kontextrecherche nutzen den Anthropic-API-Key. Die API-Recherche ist auf wenige Such- und Abrufaufrufe begrenzt; API-Kosten fallen separat an.</span>
            </span>
          </label>
          {pub?.errors?.subscriptionAux && <p className="mt-1.5 text-xs text-bad">{pub.errors.subscriptionAux}</p>}
        </div>

        <button disabled={busy} className="inline-flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-[13px] font-medium text-bg disabled:opacity-50">
          {busy ? <Loader2 size={14} className="animate-spin" /> : saved ? <Check size={14} /> : null}
          {busy ? "Teste Schlüssel …" : saved ? "Gespeichert" : "Speichern"}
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
