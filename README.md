# Podcast-Faktencheck

**Podcasts live mitlesen, als Übersicht nachlesen und Aussagen mit Quellen prüfen.**

Podcast-Faktencheck läuft lokal. Deepgram transkribiert das Audio, Claude gliedert das Gespräch und recherchiert Belege.

## Live, Übersicht und Aufnahmefenster

| Ansicht | Was sie zeigt und wofür sie da ist |
| --- | --- |
| **Live** | Beim Hören wachsen Transkript und Themenstruktur mit. Aussagen lassen sich im Gesprächskontext öffnen und prüfen. |
| **Übersicht** | Fasst den analysierten Teil der Folge nach Themen zusammen. Die wichtigsten Aussagen, Prüfergebnisse und auffälligen Befunde lassen sich nachlesen. |
| **Kleines Aufnahmefenster** | Wählt den Podcast-Tab aus und hält dessen Audiofreigabe. Es zeigt Aufnahmedauer und Status. Lass es beim Mithören offen. „Mithören beenden“ stoppt die Aufnahme. |

```mermaid
flowchart LR
    A["Podcast-Tab"] -->|"Tab-Audio teilen"| B["Kleines Aufnahmefenster"]
    B --> C["Live · Transkript und Themen"]
    C --> D["Übersicht · Kernaussagen und Prüfergebnisse"]
```

![Demo-Folge mit Themen, Unterthemen, Prüfstatus und Transkript](docs/images/episode.png)

[PR #11](https://github.com/philippbde/podcast-faktencheck/pull/11) beschreibt das Konzept, wie ein offenes Aufnahmefenster künftig einen Serverneustart überbrücken und die App überlappende Passagen und Sprecher abgleichen kann.

## So funktioniert die App

1. **Audio wählen:** Browser-Tab live teilen oder eine Episode über RSS, Apple Podcasts, eine unterstützte Podcast-Webseite oder einen direkten Audio-Link laden.
2. **Transkript erhalten:** Deepgram transkribiert das Audio mit Zeitmarken und Sprecherzuordnung.
3. **Gespräch verstehen:** Claude strukturiert Themen und Unterthemen und berücksichtigt den Gesprächskontext. Shownotes und Hinweise zu Hosts lassen sich ergänzen.
4. **Aussagen prüfen:** Je nach Prüfumfang recherchiert Claude automatisch oder auf deinen Klick. Die Detailansicht verbindet Originalzitat, Urteil, Begründung und Quellen.
5. **Weiterarbeiten:** Nach Sprecher oder Prüfstatus filtern, Stellen im Transkript nachvollziehen und Ergebnisse als Markdown oder JSON exportieren.

| Modus | Ablauf |
| --- | --- |
| **Komplett analysieren** | Die gesamte Episode wird vorab verarbeitet und nach dem eingestellten Prüfumfang geprüft. |
| **Mitlaufen** | Die Gliederung wächst beim Abspielen der Episode. |
| **Live mithören** | Geteiltes Tab-Audio wird während des Hörens transkribiert und gegliedert. Am besten mit Chrome und aktivierter Tab-Audiofreigabe. |

## Lokal starten

Voraussetzungen: **Node.js 22.13 oder neuer** mit `node:sqlite`, npm und Internetzugang. Für den Abo-Modus muss zusätzlich Claude Code auf demselben Rechner installiert und angemeldet sein.

```sh
git clone https://github.com/philippbde/podcast-faktencheck.git
cd podcast-faktencheck
npm ci
npm run dev -- --hostname 127.0.0.1
```

Öffne **http://localhost:3000/onboarding**. Die dauerhaft erreichbare Anleitung führt durch Zugänge, Prüfumfang, die erste Folge und das Lesen der Ergebnisse. Startseite und Einstellungen verlinken sie ebenfalls.

Bei einer leeren Datenbank wird eine Demo angelegt: die komplett vorbereitete RONZHEIMER.-Folge mit lokal gespeichertem Ton, Transkript, Themen und Prüfergebnissen. Sie startet im Mitlauf-Modus: Ton abspielen, dann erscheinen Transkript und Aussagen mit der Wiedergabe. Zum Anhören und Ansehen werden keine API-Zugänge benötigt; eigene Folgen benötigen die folgenden Zugänge.

![Die Einstiegsanleitung führt durch Zugänge, Prüfumfang, die erste Folge und Ergebnisse](docs/images/onboarding.png)

## Zugänge einrichten

In **Einstellungen** werden eingegebene Schlüssel vor dem Speichern getestet. Die App benötigt Deepgram für die Transkription und einen der beiden Claude-Zugänge:

| Dienst | Einrichtung |
| --- | --- |
| **Deepgram** | API-Key mit verfügbarem Guthaben eintragen. Wird auch im Claude-Abo-Modus separat abgerechnet. |
| **Claude-Abo** | Claude Code installieren, im Terminal `claude` starten und anmelden. In der App „Claude-Abo“ wählen und speichern. Abo-Limits gelten weiterhin. |
| **Anthropic-API** | Alternativ „Anthropic-API“ wählen und einen API-Key mit Guthaben hinterlegen. Die API wird separat vom Claude-Abo abgerechnet. |

Die Moduswahl gilt für neue Aufrufe der App. Laufende Aufrufe enden in ihrem bisherigen Modus. Ein automatischer kostenpflichtiger Rückfall vom Abo auf die API ist standardmäßig deaktiviert und muss ausdrücklich aktiviert werden.

Optional können `ANTHROPIC_API_KEY` und `DEEPGRAM_API_KEY` über eine lokale `.env.local` gesetzt werden; die Variablennamen stehen in [.env.example](.env.example). Für den API-Betrieb zusätzlich in der Oberfläche den API-Modus auswählen. Geheimnisse gehören weder in Commits noch in Screenshots oder Fehlerberichte.

## Die erste Folge

1. Beginne mit einer kurzen Episode und **„Das Wichtigste“** als automatischem Prüfumfang.
2. Füge auf der Startseite einen Link ein und wähle den gewünschten Modus. „Komplett analysieren“ kann direkt Verarbeitungskosten für die ganze Folge auslösen.
3. Ergänze bei Bedarf Sendung, Hosts und Shownotes unter **„Kontext zur Folge“**.
4. Öffne nach der Verarbeitung ein Thema und eine Aussage. Lies Originalzitat, Begründung und Quellen gemeinsam.

**„Nichts“** schaltet nur automatische Faktenchecks ab. Transkription, Gliederung und manuell ausgelöste Recherche können weiterhin Kosten verursachen. Angezeigte Kosten sind Schätzungen; der tatsächliche Aufwand hängt unter anderem von Länge, Prüfumfang und Zugang ab.

## Daten und Grenzen

Die App ist für **lokalen Einzelbenutzerbetrieb** ausgelegt und hat keine Benutzeranmeldung oder Mandantentrennung. Einen öffentlichen Server daher nicht ohne eigene Zugriffskontrolle betreiben.

- Sitzungen und Nutzungsdaten liegen in `data/app.db` (SQLite); Einstellungen und Schlüssel in `data/settings.json`. Diese Dateien sind von Git ausgeschlossen.
- Audio wird an Deepgram übermittelt; Gesprächsinhalte werden für Gliederung und Recherche durch Claude verarbeitet. „Lokal betrieben“ bedeutet nicht „offline verarbeitet“.
- KI-Urteile, Transkription und Sprecherzuordnung können Fehler enthalten. Quellen, Zeitbezug und Gesprächskontext selbst prüfen. „Ungeprüft“ ist kein Urteil; „unbelegt“ ist kein Beweis für Falschheit.
- Die Demo ist eine echte, vorab verarbeitete RONZHEIMER.-Folge mit lokal gespeichertem Ton. Die Prüfergebnisse stammen aus einem vorbereiteten Lauf und können veraltet sein; sie eignen sich zum Kennenlernen, nicht als Quelle aktueller Sachinformationen. Das Demo-Audio liegt unter `public/demo/`.

## Wenn etwas nicht klappt

| Problem | Nächster Schritt |
| --- | --- |
| Kein Live-Transkript | Im Freigabedialog den richtigen Browser-Tab und dessen Audio teilen. Prüfen, ob dort Ton läuft. |
| Claude-Abo nicht verfügbar | Claude Code auf dem App-Rechner anmelden und den Modus in den Einstellungen erneut speichern. |
| Abo-Limit erreicht | Freigabe des Limits abwarten und betroffene Aufträge erneut starten. Der API-Ausweichweg kostet zusätzlich. |
| API-Key abgelehnt | Fehlermeldung in den Einstellungen, Anbieterberechtigungen und Guthaben prüfen. |
| Ein Podcast-Link wird nicht erkannt | Den RSS-Feed oder einen direkten Audio-Link verwenden. Nicht jede Plattform gibt Audio frei. |

## Entwicklung und Qualität

```sh
npm test
npm run typecheck
npm run build
```

GitHub Actions führt Tests, Build und Typprüfung bei Pushes und Pull Requests aus. Die Tests laufen mit dem eingebauten Node-Test-Runner. Der Build benötigt keine echten API-Schlüssel. Für den lokalen Produktionsbetrieb nach dem Build: `npm start -- --hostname 127.0.0.1`.

Die App verwendet Next.js App Router, React, TypeScript, Tailwind CSS, Zustand und SQLite. Oberfläche und API-Routen liegen in `app/`, gemeinsame UI in `components/`, Verarbeitung und Speicherung in `lib/`, Regressionstests in `tests/`.

Vor Next.js-Änderungen die mit der installierten Version ausgelieferten Guides unter `node_modules/next/dist/docs/` und [AGENTS.md](AGENTS.md) lesen. Für Fehlerberichte bitte Schritte, erwartetes Verhalten und relevante Fehlermeldungen angeben – ohne API-Schlüssel oder private Gesprächsinhalte.
