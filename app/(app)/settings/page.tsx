"use client";
import { Check, ExternalLink, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CheckLevelPicker } from "@/components/CheckLevel";
import { useAppearance } from "@/components/ui/Appearance";
import { Card, Kbd, PageHeader, Row, Segmented, SectionTitle, Switch } from "@/components/ui/controls";
import { useSettingsSection } from "@/components/ui/Sidebar";
import type { Theme } from "@/lib/appearance";

interface Pub {
  anthropic: string | null;
  deepgram: string | null;
  openai: string | null;
  autoCheckThreshold: number;
  checkQuality: "fast" | "thorough";
  useSubscription: boolean;
  useSubscriptionAux: boolean;
  subscriptionApiFallback: boolean;
  errors?: Record<string, string>;
}

export default function SettingsPage() {
  const section = useSettingsSection();
  const router = useRouter();
  const [pub, setPub] = useState<Pub | null>(null);
  const [anthropicKey, setA] = useState("");
  const [deepgramKey, setD] = useState("");
  const [openaiKey, setO] = useState("");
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

  // Beim Wechsel des Abschnitts die Meldung „Gespeichert“ zurücknehmen
  useEffect(() => setSaved(false), [section]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Nur den offenen Abschnitt senden, damit Fehler dort erscheinen, wo gespeichert wird
        body: JSON.stringify(
          section === "claude"
            ? { anthropicKey, useSubscription: sub, useSubscriptionAux: subAux, subscriptionApiFallback: fallback }
            : section === "transkription"
              ? { deepgramKey }
              : section === "openai"
              ? { openaiKey }
              : { checkQuality: quality },
        ),
      });
      if (!res.ok) throw new Error("Die Einstellungen konnten nicht gespeichert werden. Bitte erneut versuchen.");
      const p: Pub = await res.json();
      setPub(p);
      if (section === "claude") {
        setSub(p.useSubscription);
        setSubAux(p.useSubscriptionAux);
        setFallback(p.subscriptionApiFallback);
        if (!p.errors?.anthropic) setA("");
      }
      if (section === "transkription" && !p.errors?.deepgram) setD("");
      if (section === "openai" && !p.errors?.openai) setO("");
      setSaved(!Object.keys(p.errors ?? {}).length);
      // Statuszeilen der Seitenleiste (Claude-Zugang, Transkription) neu laden
      router.refresh();
    } catch {
      setError("Die Einstellungen konnten nicht gespeichert werden. Bitte erneut versuchen.");
    } finally {
      setBusy(false);
    }
  }

  const saveBar = (
    <div className="mt-5 flex items-center justify-end gap-3">
      {error && (
        <p role="alert" className="mr-auto text-[13px] text-bad">
          {error}
        </p>
      )}
      <button disabled={busy || !pub} className="btn btn-primary btn-lg">
        {busy ? <Loader2 size={14} className="animate-spin" /> : saved ? <Check size={14} /> : null}
        {busy ? "Speichere …" : saved ? "Gespeichert" : "Speichern"}
      </button>
    </div>
  );

  return (
    <div className="mx-auto max-w-[720px]">
      {section === "allgemein" && <General />}

      {section === "claude" && (
        <form onSubmit={save}>
          <PageHeader
            title="Claude-Zugang"
            subtitle={
              <>
                <a className="text-accent hover:underline" href="/admin">Modell und Zugang pro Aufgabe festlegen</a> ·{" "}
                <a href="/onboarding" className="text-accent hover:underline">Hilfe zur Einrichtung</a>
              </>
            }
          />
          <Card>
            <Row
              title="Standardzugang"
              description="Gilt für alle Aufgaben ohne eigene Modellzuordnung."
            >
              <Segmented
                label="Claude-Standardzugang"
                disabled={!pub || busy}
                value={sub === subAux ? (sub ? "subscription" : "api") : null}
                onChange={(v) => {
                  const abo = v === "subscription";
                  setSub(abo);
                  setSubAux(abo);
                  setSaved(false);
                }}
                options={[
                  { value: "subscription", label: "Claude-Abo", title: "Claude-Abo – Standard über Claude Code" },
                  { value: "api", label: "Anthropic-API", title: "Anthropic-API – Standard über API-Guthaben" },
                ]}
              />
            </Row>
            {sub !== subAux && <Row description="Bisherige gemischte Einstellung. Wähle einen Modus, um sie zu vereinheitlichen." />}
            {(sub || subAux) && (
              <Row
                htmlFor="api-fallback"
                title="Bei Abo-Fehlern kostenpflichtig auf die API ausweichen"
                description={fallback ? "Braucht einen hinterlegten Anthropic-API-Key." : "Bei einem Abo-Limit pausiert der betroffene Auftrag. Es wird kein API-Guthaben verwendet."}
              >
                <Switch id="api-fallback" label="Bei Abo-Fehlern auf die API ausweichen" checked={fallback} onChange={(v) => (setFallback(v), setSaved(false))} disabled={!pub || busy} />
              </Row>
            )}
            {(pub?.errors?.subscription || pub?.errors?.subscriptionAux) && (
              <Row description={<span className="text-bad">{pub.errors.subscription ?? pub.errors.subscriptionAux}</span>} />
            )}
          </Card>
          <p className="mt-2 px-4 text-[12px] text-ink-3">
            Das Abo kann langsamer sein und unterliegt deinen Abo-Limits. Nach dem Speichern gilt die Auswahl für neue Aufrufe; laufende Aufrufe laufen noch im bisherigen Modus zu Ende.
          </p>

          <SectionTitle aside="optional im Abo-Modus">Anthropic-API-Key</SectionTitle>
          <Card>
            <KeyRow
              id="anthropic-key"
              title="API-Key"
              status={pub?.anthropic}
              error={pub?.errors?.anthropic}
              value={anthropicKey}
              onChange={setA}
              placeholder="sk-ant-…"
              help={
                <>
                  Unter <Ext href="https://console.anthropic.com/settings/keys">console.anthropic.com → API Keys</Ext> einen Schlüssel erstellen. Das ist ein eigenes Konto, getrennt vom Claude-Abo, und
                  braucht etwas Guthaben (Billing). Nur nötig für den API-Modus oder den ausdrücklich aktivierten API-Ausweichweg.
                </>
              }
            />
          </Card>
          <KeysNote />
          {saveBar}
        </form>
      )}

      {section === "openai" && (
        <form onSubmit={save}>
          <PageHeader
            title="OpenAI"
            subtitle={
              <>
                Optional für die <a className="text-accent hover:underline" href="/admin/decisions">Decisions API</a> und OpenAI-Modelle in der{" "}
                <a className="text-accent hover:underline" href="/admin">KI-Steuerung</a>.
              </>
            }
          />
          <Card>
            <KeyRow
              id="openai-key"
              title="OpenAI-API-Key"
              status={pub?.openai}
              error={pub?.errors?.openai}
              value={openaiKey}
              onChange={setO}
              placeholder="sk-…"
              help={
                <>
                  Unter <Ext href="https://platform.openai.com/api-keys">platform.openai.com → API keys</Ext> einen Schlüssel erstellen und Guthaben aufladen. Das ist getrennt vom ChatGPT-Abo. Das Testen des Schlüssels kostet nichts.
                </>
              }
            />
          </Card>
          <KeysNote />
          {saveBar}
        </form>
      )}

      {section === "transkription" && (
        <form onSubmit={save}>
          <PageHeader title="Transkription" subtitle="Deepgram wandelt Audio in Text um und erkennt die Sprecher." />
          <Card>
            <KeyRow
              id="deepgram-key"
              title="Deepgram-API-Key"
              status={pub?.deepgram}
              error={pub?.errors?.deepgram}
              value={deepgramKey}
              onChange={setD}
              placeholder="Deepgram API Key"
              help={
                <>
                  Kostenlos registrieren auf <Ext href="https://console.deepgram.com/signup">console.deepgram.com</Ext> (mit Startguthaben), dann unter „API Keys“ einen Schlüssel anlegen.
                  Transkription kostet unter 1 Cent pro Podcast-Minute.
                </>
              }
            />
          </Card>
          <KeysNote />
          {saveBar}
        </form>
      )}

      {section === "pruefen" && (
        <form onSubmit={save}>
          <PageHeader title="Prüfen" subtitle="Wie viel automatisch geprüft wird und wie gründlich." />
          <SectionTitle>Automatisch prüfen</SectionTitle>
          <Card>
            <CheckLevelPicker onSaved={setLevelMsg} />
          </Card>
          <p className={`mt-2 px-4 text-[12px] ${levelMsg ? "text-ok" : "text-ink-3"}`}>
            {levelMsg || "Was nicht automatisch geprüft wird, prüfst du per Klick. Wird sofort gespeichert, auch während einer laufenden Folge."}
          </p>

          <SectionTitle>Gründlichkeit der Faktenchecks</SectionTitle>
          <Card>
            {(
              [
                ["fast", "Standard (Vorgabe Sonnet)", "Gezielte Recherche, mehr Aufwand bei Gruppen, Hinweisen und Fachfragen"],
                ["thorough", "Gründlich (Vorgabe Opus)", "Höherer Denkaufwand und mehr Spielraum für die Quellensuche"],
              ] as const
            ).map(([k, label, hint]) => (
              <label key={k} className="card-row cursor-pointer">
                <input type="radio" name="quality" className="radio" checked={quality === k} disabled={!pub || busy} onChange={() => (setQ(k), setSaved(false))} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium">{label}</span>
                  <span className="block text-[12px] text-ink-2">{hint}</span>
                </span>
              </label>
            ))}
          </Card>
          <p className="mt-2 px-4 text-[12px] text-ink-3">
            Die Auswahl gilt für Abo und API. Die KI-Steuerung kann ein anderes Modell vorgeben. Bei aktiver Kostenbremse prüft höchstens Sonnet. Im Abo zählt jede Prüfung zum Nutzungslimit. Über die API fallen Kosten für Tokens und Websuchen an.
          </p>
          {saveBar}
        </form>
      )}

      {section === "tastatur" && <Shortcuts />}
    </div>
  );
}

// ---------------------------------------------------------------- Allgemein

const THEMES: { value: Theme; label: string }[] = [
  { value: "light", label: "Hell" },
  { value: "system", label: "System" },
  { value: "dark", label: "Dunkel" },
  { value: "black", label: "Schwarz" },
  { value: "warm", label: "Warm" },
];

function General() {
  const [a, set] = useAppearance();
  return (
    <>
      <PageHeader title="Allgemein" subtitle="Die Darstellung gilt sofort und wird in diesem Browser gespeichert." />
      <Card>
        <div className="card-row flex-col items-stretch gap-3">
          <span className="text-[13px] font-medium">Design</span>
          <div role="radiogroup" aria-label="Design" className="grid grid-cols-3 gap-x-3 gap-y-4 sm:grid-cols-5">
            {THEMES.map((t) => (
              <label key={t.value} className="group flex cursor-pointer flex-col items-center gap-2.5">
                <ThemePreview theme={t.value} selected={a.theme === t.value} />
                <span className="flex items-center gap-2 text-[13px]">
                  <input type="radio" name="theme" className="radio" checked={a.theme === t.value} onChange={() => set({ theme: t.value })} />
                  {t.label}
                </span>
              </label>
            ))}
          </div>
        </div>
        <Row title="Transkriptbreite" description="Wie breit die Transkriptspalte neben einer Folge wird.">
          <Segmented
            label="Transkriptbreite"
            value={a.width}
            onChange={(width) => set({ width })}
            options={[
              { value: "narrow", label: "Schmal" },
              { value: "medium", label: "Mittel" },
              { value: "wide", label: "Breit" },
            ]}
          />
        </Row>
        <Row title="Bewegung" description="Übergänge und Animationen reduzieren oder der Systemeinstellung folgen.">
          <Segmented
            label="Bewegung"
            value={a.motion}
            onChange={(motion) => set({ motion })}
            options={[
              { value: "system", label: "System" },
              { value: "reduced", label: "Reduziert" },
            ]}
          />
        </Row>
      </Card>
    </>
  );
}

type Palette = { bg: string; side: string; card: string; line: string; ink: string; accent: string };
const PAL: Record<"light" | "dark" | "black" | "warmLight" | "warmDark", Palette> = {
  light: { bg: "#f7f7f8", side: "#e9e9ec", card: "#ffffff", line: "#dcdce0", ink: "#c7c7cc", accent: "#007aff" },
  dark: { bg: "#1e1e1f", side: "#2a2a2c", card: "#323234", line: "#3a3a3c", ink: "#5a5a5e", accent: "#0a84ff" },
  black: { bg: "#000000", side: "#111112", card: "#1a1a1c", line: "#262628", ink: "#4a4a4d", accent: "#0a84ff" },
  warmLight: { bg: "#faf7f2", side: "#efe8dc", card: "#fffdf9", line: "#e3dacb", ink: "#d3c8b6", accent: "#007aff" },
  warmDark: { bg: "#1f1d1a", side: "#2a2622", card: "#33302a", line: "#3d3832", ink: "#5f574d", accent: "#0a84ff" },
};

/** Kleines Fensterbild des Designs; System und Warm zeigen hell und dunkel diagonal geteilt. */
function ThemePreview({ theme, selected }: { theme: Theme; selected: boolean }) {
  const split: Record<Theme, [Palette, Palette | null]> = {
    light: [PAL.light, null],
    system: [PAL.light, PAL.dark],
    dark: [PAL.dark, null],
    black: [PAL.black, null],
    warm: [PAL.warmLight, PAL.warmDark],
  };
  const [first, second] = split[theme];
  return (
    <span
      className={`relative block aspect-[1.45] w-full overflow-hidden rounded-[10px] transition-shadow ${selected ? "ring-[3px] ring-accent ring-offset-2 ring-offset-surface" : "ring-1 ring-line group-hover:ring-line-strong"}`}
      aria-hidden
    >
      <Mini p={first} />
      {second && (
        <span className="absolute inset-0" style={{ clipPath: "polygon(62% 0, 100% 0, 100% 100%, 38% 100%)" }}>
          <Mini p={second} />
        </span>
      )}
    </span>
  );
}

function Mini({ p }: { p: Palette }) {
  return (
    <span className="absolute inset-0 flex gap-[6%] p-[8%]" style={{ background: p.bg }}>
      <span className="flex w-[28%] flex-col gap-[10%] rounded-[4px] p-[6%]" style={{ background: p.side }}>
        <span className="flex gap-[8%]">
          {["#ff5f57", "#febc2e", "#28c840"].map((c) => (
            <span key={c} className="size-[5px] rounded-full" style={{ background: c }} />
          ))}
        </span>
        {[70, 55, 62].map((w, i) => (
          <span key={i} className="h-[3px] rounded-full" style={{ width: `${w}%`, background: i === 0 ? p.accent : p.ink }} />
        ))}
      </span>
      <span className="flex flex-1 flex-col gap-[10%]">
        <span className="h-[5px] w-[45%] rounded-full" style={{ background: p.ink }} />
        <span className="flex-1 rounded-[4px] border" style={{ background: p.card, borderColor: p.line }} />
        <span className="h-[18%] rounded-[4px] border" style={{ background: p.card, borderColor: p.line }} />
      </span>
    </span>
  );
}

// ---------------------------------------------------------------- Tastenkürzel

function Shortcuts() {
  const rows: [string, string, React.ReactNode][] = [
    ["Springen", "Thema, Unterthema oder Aussage der Folge suchen.", <><Kbd>⌘</Kbd><Kbd>K</Kbd><span className="px-1 text-ink-3">oder</span><Kbd>/</Kbd></>],
    ["Eine Ebene hoch", "Von der Aussage zum Unterthema, zum Thema, zur Folge.", <><Kbd>Esc</Kbd><span className="px-1 text-ink-3">oder</span><Kbd>⌫</Kbd></>],
    ["Vorheriges und nächstes", "Geschwister auf derselben Ebene; auf der Folgenseite die Kacheln wählen. Am Handy wischen.", <><Kbd>←</Kbd><Kbd>→</Kbd></>],
    ["Öffnen", "Gewählte Kachel öffnen.", <Kbd>↵</Kbd>],
    ["Transkript", "Transkriptspalte ein- oder ausblenden.", <Kbd>T</Kbd>],
    ["Statistiken für Nerds", "Diagnose-Einblendung einer Folge.", <Kbd>N</Kbd>],
  ];
  return (
    <>
      <PageHeader title="Tastenkürzel" subtitle="Gelten in der Ansicht einer Folge, solange kein Eingabefeld aktiv ist." />
      <Card>
        {rows.map(([title, description, keys]) => (
          <Row key={title} title={title} description={description}>
            <span className="flex items-center gap-1">{keys}</span>
          </Row>
        ))}
      </Card>
    </>
  );
}

// ---------------------------------------------------------------- Bausteine

function KeysNote() {
  return <p className="mt-2 px-4 text-[12px] text-ink-3">Die Schlüssel bleiben auf diesem Mac (Datei data/settings.json) und werden nur an den jeweiligen Anbieter (Anthropic, OpenAI, Deepgram) gesendet.</p>;
}

function KeyRow(p: {
  id: string;
  title: string;
  status?: string | null;
  error?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  help: React.ReactNode;
}) {
  return (
    <div className="card-row flex-col items-stretch gap-2">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={p.id} className="text-[13px] font-medium">
          {p.title}
        </label>
        {p.status ? (
          <span className="flex items-center gap-1 text-[12px] text-ok">
            <Check size={12} /> hinterlegt ({p.status})
          </span>
        ) : (
          <span className="text-[12px] text-warn">fehlt</span>
        )}
      </div>
      <input
        id={p.id}
        type="password"
        autoComplete="off"
        value={p.value}
        onChange={(e) => p.onChange(e.target.value)}
        placeholder={p.status ? "Neuen Schlüssel einfügen, um ihn zu ersetzen" : p.placeholder}
        className="field font-mono"
      />
      {p.error && <p className="text-[12px] text-bad">{p.error}</p>}
      <p className="text-[12px] leading-snug text-ink-2">{p.help}</p>
    </div>
  );
}

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent hover:underline">
      {children}
      <ExternalLink size={10} />
    </a>
  );
}
