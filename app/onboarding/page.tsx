import { ArrowLeft, ArrowRight, BookOpen, Headphones, KeyRound, SlidersHorizontal } from "lucide-react";
import { getSnapshot } from "@/lib/db";
import { DEMO_ID } from "@/lib/seed";
import { getSettings, llmProviderFor } from "@/lib/settings";
import { levelOf } from "@/lib/checklevels";

export const dynamic = "force-dynamic";

const action = "inline-flex items-center gap-2 rounded-full bg-ink px-4 py-2 text-sm font-medium text-bg";
const card = "scroll-mt-6 rounded-2xl border border-line bg-surface p-5 sm:p-7";

export default function OnboardingPage() {
  const settings = getSettings();
  const providerLabel = (p: string) => p === "opencode" ? "kostenlos über OpenCode" : p === "claude-cli" ? "über das Claude-Abo" : "über die Anthropic-API";
  const demo = getSnapshot(DEMO_ID);
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-16">
      <a href="/" className="mb-8 inline-flex items-center gap-1.5 text-sm text-ink-2"><ArrowLeft size={14} /> Zur Startseite</a>
      <p className="text-xs font-semibold uppercase tracking-widest text-accent">Erste Schritte</p>
      <h1 className="mt-2 text-3xl font-semibold">Vom Podcast zur überprüfbaren Aussage.</h1>
      <p className="mt-3 text-ink-2">Die App transkribiert Audio, ordnet das Gespräch in Themen und recherchiert prüfbare Aussagen. Hier richtest du deine Zugänge ein und lernst den Ablauf kennen.</p>
      {demo && (
        <a href={`/session/${demo.session.id}`} className="mt-6 flex items-center gap-4 rounded-2xl bg-ink px-5 py-4 text-bg transition hover:opacity-95">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-bg/15"><Headphones size={18} /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">Ohne Zugänge starten: Demo anhören</span>
            <span className="block truncate text-[13px] text-bg/70">{demo.session.title}</span>
            <span className="mt-0.5 block text-[12px] text-bg/60">Ton starten – Transkript und Prüfergebnisse laufen mit, ohne Zugänge.</span>
          </span>
          <ArrowRight size={17} className="shrink-0" />
        </a>
      )}
      <nav aria-label="Schritte der Einrichtung" className="my-6 flex flex-wrap gap-2 text-sm">
        {["Zugänge", "Prüfumfang", "Erste Folge", "Ergebnisse"].map((label, i) => <a key={label} href={`#schritt-${i + 1}`} className="rounded-full border border-line px-3 py-1.5 hover:bg-surface-2">{i + 1}. {label}</a>)}
      </nav>
      <div className="space-y-4">
        <section id="schritt-1" className={card} aria-labelledby="zugang-title">
          <KeyRound className="mb-3 text-accent" size={22} />
          <h2 id="zugang-title" className="text-xl font-semibold">1. Zwei Zugänge einrichten</h2>
          <p className="mt-2 text-sm text-ink-2">Deepgram wandelt Audio in Text um. Die KI gliedert das Gespräch und recherchiert die Aussagen – über dein Claude-Abo, die Anthropic-API oder kostenlos über OpenCode. Deepgram brauchst du in jedem Fall für eigene Folgen.</p>
          <div className="mt-4 space-y-4 text-sm">
            <div><h3 className="font-semibold">Claude: Abo oder API wählen</h3><p className="mt-1 text-ink-2">Mit einem unterstützten Claude-Abo: Claude Code auf dem Rechner installieren, auf dem die App läuft, dort im Terminal <code className="rounded bg-surface-2 px-1">claude</code> starten und anmelden. In den Einstellungen „Claude-Abo“ wählen und speichern. Die App prüft dabei die Anmeldung; Abo-Limits gelten weiterhin.</p></div>
            <div><h3 className="font-semibold">Alternativ: Anthropic-API</h3><p className="mt-1 text-ink-2">Einen API-Key mit verfügbarem Guthaben in den Einstellungen eintragen und „Anthropic-API“ wählen. API-Nutzung wird separat vom Claude-Abo berechnet. Der kostenpflichtige Ausweichweg bei Abo-Fehlern bleibt aus, sofern du ihn nicht ausdrücklich einschaltest.</p></div>
            <div><h3 className="font-semibold">Oder: kostenlos über OpenCode</h3><p className="mt-1 text-ink-2">OpenCode auf dem Rechner installieren und einmal starten, dann in den Einstellungen „Kostenlos – über OpenCode“ wählen und ein Free-Modell aussuchen. Kein Schlüssel und kein Guthaben nötig; dafür gelten Kontingente der kostenlosen Modelle und die Ergebnisse sind schwächer als bei Claude. Die Transkription über Deepgram bleibt kostenpflichtig.</p></div>
            <div><h3 className="font-semibold">Deepgram: API-Key hinterlegen</h3><p className="mt-1 text-ink-2">Einen Deepgram-Key für die Transkription eintragen und speichern. Die Einstellungen verlinken die Anbieter und zeigen Fehler beim Verbindungstest. Deepgram wird auch im Claude-Abo-Modus separat abgerechnet.</p></div>
          </div>
          <p className="my-4 rounded-xl bg-surface-2 p-3 text-sm">Aktuell: KI {providerLabel(llmProviderFor(settings, "check"))} (Faktenchecks) · {providerLabel(llmProviderFor(settings, "aux"))} (Gliederung) · Deepgram {settings.deepgramKey ? "Key vorhanden" : "Key fehlt"}.</p>
          <a className={action} href="/settings">Zugänge einrichten <ArrowRight size={15} /></a>
          <p className="mt-3 text-xs text-ink-3">Danach über „Erste Schritte“ hierher zurückkehren. Die Schlüssel bleiben auf dem App-Server; Audio wird zur Transkription an Deepgram gesendet, Gesprächsinhalte werden von Claude verarbeitet. Nutze nur Aufnahmen, die du dafür verwenden darfst.</p>
        </section>
        <section id="schritt-2" className={card} aria-labelledby="umfang-title">
          <SlidersHorizontal className="mb-3 text-accent" size={22} />
          <h2 id="umfang-title" className="text-xl font-semibold">2. Klein anfangen und Kosten verstehen</h2>
          <p className="mt-2 text-sm text-ink-2">Für den Einstieg eignet sich „Das Wichtigste“: zentrale Zahlen und Tatsachen werden automatisch geprüft. „Nichts“ bedeutet nur manuelle Faktenchecks; Transkription und Gliederung laufen trotzdem und können Kosten verursachen.</p>
          <p className="mt-3 text-sm text-ink-2">Aktuell ausgewählt: <strong className="text-ink">{levelOf(settings.autoCheckThreshold).label}</strong>. Ein höherer Prüfumfang erzeugt mehr Recherche. Kostenangaben sind Schätzungen, keine festen Preiszusagen. Im Abo zählen Nutzungslimits; im API-Modus zählt dein API-Guthaben.</p>
          <a href="/settings" className="mt-4 inline-block text-sm font-medium text-accent underline">Prüfumfang in den Einstellungen wählen</a>
        </section>
        <section id="schritt-3" className={card} aria-labelledby="folge-title">
          <Headphones className="mb-3 text-accent" size={22} />
          <h2 id="folge-title" className="text-xl font-semibold">3. Die erste Folge starten</h2>
          <p className="mt-2 text-sm text-ink-2">Starte mit einer kurzen Folge. Auf der Startseite kannst du einen RSS-Feed, Apple-Podcasts-Link, eine unterstützte Podcast-Webseite oder einen direkten Audio-Link einfügen und gegebenenfalls eine Folge auswählen.</p>
          <dl className="mt-4 space-y-3 text-sm">
            <div><dt className="font-semibold">Komplett analysieren</dt><dd className="text-ink-2">Die ganze Folge wird vorab transkribiert, gegliedert und entsprechend deinem Prüfumfang geprüft. Das kann sofort Kosten für die gesamte Folge auslösen.</dd></div>
            <div><dt className="font-semibold">Mitlaufen</dt><dd className="text-ink-2">Die Gliederung wächst beim Abspielen. Dieser Modus begleitet dich beim Hören.</dd></div>
            <div><dt className="font-semibold">Live mithören</dt><dd className="text-ink-2">Für Audio in einem anderen Browser-Tab: eine Live-Session starten, den gewünschten Tab teilen und die Audiofreigabe aktivieren. Verwende dafür am besten Chrome. Ohne geteilten Ton entsteht kein Transkript.</dd></div>
          </dl>
          <p className="mt-4 text-sm text-ink-2">Optional vor dem Start: Unter „Kontext zur Folge“ Sendung, Hosts und Shownotes ergänzen. Das hilft bei der Einordnung und kann zusätzliche Recherche auslösen.</p>
        </section>
        <section id="schritt-4" className={card} aria-labelledby="ergebnis-title">
          <BookOpen className="mb-3 text-accent" size={22} />
          <h2 id="ergebnis-title" className="text-xl font-semibold">4. Ergebnisse nachvollziehen</h2>
          <p className="mt-2 text-sm text-ink-2">Öffne ein Thema und anschließend eine Aussage. Vergleiche Originalzitat, Begründung und verlinkte Quellen. Das Transkript hilft dir, den Gesprächskontext zu prüfen; automatisch zugeordnete Sprecher kannst du korrigieren.</p>
          <p className="mt-3 text-sm text-ink-2">„Ungeprüft“ ist noch kein Urteil. „Unbelegt“ heißt, dass die Recherche keine ausreichende Grundlage gefunden hat. KI-Ergebnisse können falsch oder unvollständig sein – besonders bei Ironie, unklaren Bezügen und aktuellen Entwicklungen.</p>
          <p className="mt-3 text-sm text-ink-2">Bei fehlendem Ton prüfe die Tab-Audiofreigabe. Bei Zugangsfehlern prüfe die Einstellungen; bei einem Abo-Limit warte auf dessen Freigabe und starte den betroffenen Auftrag erneut.</p>
          <a href="/" className={`${action} mt-5`}>Zur Startseite und erste Folge wählen <ArrowRight size={15} /></a>
          <p className="mt-3 text-xs text-ink-3">Noch ohne Zugänge? Bei einer frischen Installation liegt eine Demo im Verlauf bereit. Ihre vorbereiteten Inhalte zeigen die Oberfläche; sie sind keine aktuelle Recherche.</p>
        </section>
      </div>
    </main>
  );
}
