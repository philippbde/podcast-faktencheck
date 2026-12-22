# Podcast-Faktencheck

**Podcasts live mitlesen, als Übersicht nachlesen und Aussagen mit Quellen prüfen.**

Podcast-Faktencheck läuft lokal. Deepgram transkribiert das Audio, Claude gliedert das Gespräch und recherchiert Belege.

## Mitlesen, Gliederung und Übersicht

### Mitlesen

Die Ansicht „Mitlesen“ zeigt den aktuellen Gesprächsstrang und die Aussagen zur gehörten Stelle. Daneben läuft das Transkript mit.

![Ansicht „Mitlesen“ der Demo bei Minute 4 mit Aussagen, Prüfergebnissen und Transkript](docs/images/live.png)

### Gliederung

In der Gliederung findest du Aussagen nach Thema und Unterthema.

### Übersicht

Die Übersicht fasst die Folge nach Themen zusammen und zeigt die Verteilung der Prüfergebnisse.

![Übersicht der Demo mit Zusammenfassung, Faktencheck-Bilanz und Themen](docs/images/uebersicht.png)

### Kleines Aufnahmefenster

Hier wählst du den Podcast-Tab und teilst dessen Audio. Lass das Fenster beim Mithören offen, damit die Audiofreigabe aktiv bleibt. Du kannst es klein neben den Podcast legen.

Ohne eigene Kontextangabe recherchiert die App, welche Folge du hörst. Mit der Chrome-Erweiterung nutzt sie Tabtitel und Domain zusammen mit dem Intro; damit kann die Recherche nach etwa 20 Sekunden gesprochenem Inhalt starten. Ohne diese Hinweise startet sie nach etwa 45 Sekunden anhand des Transkripts. Die automatische Suche läuft parallel zur Gliederung. Die Erweiterung kann einen anderen Wiedergabe-Tab melden. Deshalb dienen Titel und Domain nur als Suchhinweise für Claude und werden mit dem Gespräch abgeglichen. Die vollständige Tab-Adresse wird nicht übermittelt. Bei einem eindeutigen Treffer meldet sie den Folgentitel und übernimmt den recherchierten Kontext. Ist die Zuordnung unklar, erscheint **„Link ergänzen“**: Dort kannst du die Episodenseite oder Shownotes angeben und die Recherche erneut starten. Die Hinweise bleiben in der Folge sichtbar. Die automatische Recherche kann je nach Zugang Kosten verursachen.

![Kleines Aufnahmefenster vor der Tab-Auswahl mit der Schaltfläche „Tab wählen und mithören“](docs/images/aufnahmefenster.png)

[PR #11](https://github.com/philippbde/podcast-faktencheck/pull/11) beschreibt das Konzept, wie ein offenes Aufnahmefenster einen Serverneustart überbrücken und die App überlappende Passagen und Sprecher abgleichen kann.

## So funktioniert die App

1. **Audio wählen:** Browser-Tab live teilen oder eine Folge über RSS, Apple Podcasts, eine unterstützte Podcast-Webseite oder einen direkten Audio-Link laden.
2. **Transkript erhalten:** Deepgram transkribiert das Audio mit Zeitmarken und Sprecherzuordnung.
3. **Gespräch verstehen:** Claude strukturiert Themen und Unterthemen und berücksichtigt den Gesprächskontext. Shownotes und Hinweise zu Hosts lassen sich ergänzen.
4. **Aussagen prüfen:** Je nach Prüfumfang recherchiert Claude automatisch oder auf deinen Klick. Die Detailansicht verbindet Originalzitat, Urteil, Prüfergebnis, Begründung und Quellen.
5. **Weiterarbeiten:** Nach Sprecher oder Prüfstatus filtern, Stellen im Transkript nachvollziehen und Ergebnisse als Markdown oder JSON exportieren.

| Modus | Ablauf |
| --- | --- |
| **Vorab** | Die gesamte Folge wird vorab verarbeitet und nach dem eingestellten Prüfumfang geprüft. |
| **Beim Abspielen** | Gliederung und Faktenchecks folgen der Wiedergabe. |
| **Tab mithören** | Geteiltes Tab-Audio wird während des Hörens transkribiert und gegliedert. Am besten mit Chrome und aktivierter Tab-Audiofreigabe. |

## Lokal starten

Voraussetzungen: **Node.js 22.13 oder neuer** mit `node:sqlite`, npm und Internetzugang. Für den Abo-Modus muss zusätzlich Claude Code auf demselben Rechner installiert und angemeldet sein.

```sh
git clone https://github.com/philippbde/podcast-faktencheck.git
cd podcast-faktencheck
npm ci
npm run dev -- --hostname 127.0.0.1
```

Öffne **http://localhost:3000/onboarding**. Die dauerhaft erreichbare Anleitung führt durch Zugänge, Prüfumfang, die erste Folge und das Lesen der Ergebnisse. Startseite und Einstellungen verlinken sie ebenfalls.

Bei einer leeren Datenbank wird eine Demo angelegt: die komplett vorbereitete RONZHEIMER.-Folge mit lokal gespeichertem Ton, Transkript, Themen und Prüfergebnissen. Sie öffnet „Mitlesen“. Beim Abspielen erscheinen Transkript und Aussagen zur gehörten Stelle. Zum Anhören und Ansehen werden keine API-Zugänge benötigt; eigene Folgen benötigen die folgenden Zugänge.

## Zugänge einrichten

In **Einstellungen** werden eingegebene Schlüssel vor dem Speichern getestet. Die App benötigt Deepgram für die Transkription und einen der beiden Claude-Zugänge:

| Dienst | Einrichtung |
| --- | --- |
| **Deepgram** | API-Key mit verfügbarem Guthaben eintragen. Für das Mithören im Tab braucht der Key mindestens die Projektrolle Member, um temporäre Tokens auszustellen. Deepgram wird separat abgerechnet. |
| **Claude-Abo** | Claude Code installieren, im Terminal `claude` starten und anmelden. In der App „Claude-Abo“ wählen und speichern. Abo-Limits gelten weiterhin. |
| **OpenAI (optional)** | API-Key für die Decisions API und GPT-6 Luna in der KI-Steuerung. Die App prüft ihn über die kostenlose Modellliste. |
| **Anthropic-API** | Alternativ „Anthropic-API“ wählen und einen API-Key mit Guthaben hinterlegen. Die API wird separat vom Claude-Abo abgerechnet. |

Die Moduswahl gilt für neue Aufrufe der App ohne individuelle Zuordnung. Laufende Aufrufe enden in ihrem bisherigen Modus. Ein automatischer kostenpflichtiger Rückfall vom Abo auf die API ist standardmäßig deaktiviert und muss ausdrücklich aktiviert werden.

Optional können `ANTHROPIC_API_KEY`, `DEEPGRAM_API_KEY` und `OPENAI_API_KEY` über eine lokale `.env.local` gesetzt werden; die Variablennamen stehen in [.env.example](.env.example). Für den API-Betrieb zusätzlich in der Oberfläche den API-Modus auswählen. Geheimnisse gehören weder in Commits noch in Screenshots oder Fehlerberichte.

## KI-Steuerung

Unter **Administration → KI-Steuerung** (`/admin`) lassen sich Gliederung, Gliederungsprüfung, Gewichtung, Sprecherzuordnung, Kontextrecherche, Faktencheck, Einordnung und Folgenübersicht unabhängig auf Claude Haiku 5.5, Sonnet 5.5, Sonnet 5.6 oder Opus 5.5 verteilen. Faktenchecks laufen standardmäßig mit Sonnet 5.6: Im blinden Vergleich an 20 Aussagen war es bei gleichem Recherchebudget zehnmal besser und einmal schlechter als 5.5, braucht aber etwa 22 statt 15 Sekunden je Prüfung. Abo und API können parallel laufen. Die Transkription bleibt bei Deepgram.

- **OpenAI · Codex (ChatGPT)** nutzt die mit `codex login` angemeldete CLI auf dem Server (im PATH oder unter `~/.local/bin/codex`). Wähle Codex als Haupt- oder Ersatzmodell für Gliederung, Gliederungsprüfung, Gewichtung, Sprecherzuordnung, Einordnung oder Folgenübersicht. Die App sendet den jeweiligen Aufgabenkontext an OpenAI. Sie nutzt das Standardmodell der CLI ohne persönliche Konfiguration und prüft die Anmeldung vor jedem Aufruf. Es gelten die ChatGPT-Nutzungslimits. Kontextrecherche und Faktencheck mit Quellenprüfung bleiben bei Claude.
- **Standard** übernimmt den globalen Zugang, die Modellvorgabe und den globalen Ausweichweg. Eine eigene Zuordnung ersetzt alle drei. Über den Pfeil kannst du Denkaufwand, ein Zeitlimit pro Versuch und ein Ersatzmodell wählen. Das Zeitlimit kann bestehende Grenzen des Zugangs weiter verkürzen.
- **Speichern** gilt für neu beginnende Aufträge, auch in laufenden Folgen. API-Aufträge verbrauchen Guthaben. Ein API-Ersatzmodell benötigt eine separate Freigabe. Ein Abbruch durch den Nutzer löst keinen Ersatz aus.
- Die Prüfqualität steuert weiterhin die Recherche. Die Kostenbremse begrenzt beim Faktencheck auch das Ersatzmodell auf höchstens Sonnet. Die letzten acht Aufträge zeigen die gewählte und die gemeldete Modellversion.
- Am Limit des Claude-Abos pausiert die App und macht danach selbst weiter, auch nach einem Neustart. Aufgaben mit einem Ersatzmodell laufen in der Zwischenzeit darüber.

### Decisions

Unter `/admin/decisions` beantwortet `gpt-6-luna` über die Decisions API kurze Ja/Nein-Fragen für sieben Aufgaben: Prüfauswahl, Zweitmeinung, Quellenabdeckung, Einordnung bei Bedarf, Gemeinsam prüfen, Themensprung und Gliederungsprüfung bei Bedarf. Jede Aufgabe steht auf **Aus** (Standard), **Beobachten** (Antworten speichern, nichts ändern) oder **Aktiv**. Die Antworten steuern nur Auswahl und Aufwand, nie Urteile oder Texte. Bei Fehlern oder nach drei Sekunden läuft alles wie ohne Decisions weiter, am Tageslimit von 0,25 $ gehen keine Anfragen mehr hinaus. Aussagen, Zitate, Belegstellen, Einordnungen und die Beschreibung des Gesprächsstils gehen dabei an OpenAI, bei den beiden letzten Aufgaben auch die Gliederung und das laufende Transkript.

Im Messlauf vom 22.12.2026 erreichte keine der fünf gemessenen Aufgaben ihr Ziel. „Einordnung bei Bedarf“ und „Gliederungsprüfung bei Bedarf“ sind nicht gemessen. Einzelheiten stehen im [Sanierungsplan](docs/sanierungsplan.md).

`node scripts/evaluate-decisions.cjs` zeigt Testmengen und geschätzte Kosten des Messlaufs, ohne etwas anzufragen. Mit `--only themensprung` misst er nur den Themensprung. Erst mit `--run` startet er und stoppt spätestens bei 25 US-Cent. Die Ergebnisse liegen in `data/messung/` und enthalten Zitate, der Ordner ist von Git ausgeschlossen.

## Die erste Folge

1. Beginne mit einer kurzen Folge und **„Wichtiges“** als automatischem Prüfumfang.
2. Füge auf der Startseite einen Link ein und wähle den gewünschten Modus. „Vorab“ kann direkt Verarbeitungskosten für die ganze Folge auslösen.
3. Ergänze bei Bedarf Sendung, Hosts und Shownotes unter **„Kontext zur Folge“**.
4. Öffne in der Gliederung ein Thema, ein Unterthema und eine Aussage. Lies Originalzitat, Begründung und Quellen gemeinsam.

**„Manuell“** startet Faktenchecks nur auf deinen Auftrag. Transkription, Gliederung und manuell ausgelöste Recherche können weiterhin Kosten verursachen. Angezeigte Kosten sind Schätzungen; der tatsächliche Aufwand hängt unter anderem von Länge, Prüfumfang und Zugang ab.

Das [Glossar](docs/glossar.md) erklärt die Begriffe für Ansichten, Faktenchecks und Einordnungen.

## Daten und Grenzen

Die App ist für **lokalen Einzelbenutzerbetrieb** ausgelegt und hat keine Benutzeranmeldung oder Mandantentrennung. Einen öffentlichen Server daher nicht ohne eigene Zugriffskontrolle betreiben.

- Sitzungen und Nutzungsdaten liegen in `data/app.db` (SQLite); Einstellungen und Schlüssel in `data/settings.json`. Diese Dateien sind von Git ausgeschlossen.
- Audio wird an Deepgram übermittelt; Gesprächsinhalte werden für Gliederung und Recherche durch Claude verarbeitet, bei eingeschalteten Decisions oder entsprechender Modellwahl auch durch OpenAI. „Lokal betrieben“ bedeutet nicht „offline verarbeitet“.
- KI-Urteile, Transkription und Sprecherzuordnung können Fehler enthalten. Quellen, Zeitbezug und Gesprächskontext selbst prüfen. „Ungeprüft“ ist kein Urteil; „unbelegt“ ist kein Beweis für Falschheit.
- Die Demo ist eine echte, vorab verarbeitete RONZHEIMER.-Folge mit lokal gespeichertem Ton. Die Prüfergebnisse stammen aus einem vorbereiteten Lauf und können veraltet sein; sie eignen sich zum Kennenlernen, nicht als Quelle aktueller Sachinformationen. Das Demo-Audio liegt unter `public/demo/`.

## Wenn etwas nicht klappt

| Problem | Nächster Schritt |
| --- | --- |
| Kein Live-Transkript | Im Freigabedialog den richtigen Browser-Tab und dessen Audio teilen. Prüfen, ob dort Ton läuft. |
| Claude-Abo nicht verfügbar | Claude Code auf dem App-Rechner anmelden und den Modus in den Einstellungen erneut speichern. |
| Abo-Limit erreicht | Nichts tun: Die App pausiert und holt Gliederung und Prüfungen nach dem Limit selbst nach. Der API-Ausweichweg kostet zusätzlich. |
| API-Key abgelehnt | Fehlermeldung in den Einstellungen, Anbieterberechtigungen und Guthaben prüfen. |
| Ein Podcast-Link wird nicht erkannt | Den RSS-Feed oder einen direkten Audio-Link verwenden. Nicht jede Plattform gibt Audio frei. |

## Entwicklung und Qualität

```sh
npm test
npm run typecheck
npm run build
```

GitHub Actions führt Tests, Build und Typprüfung bei Pushes und Pull Requests aus. Die Tests laufen mit dem eingebauten Node-Test-Runner. Der Build benötigt keine echten API-Schlüssel. Für den lokalen Produktionsbetrieb nach dem Build: `npm start -- --hostname 127.0.0.1`. Der laufende Server verwendet eine eigene Kopie des Builds. Sobald ein neuer Build fertig ist, übernimmt ihn der Server beim nächsten Start.

Die App verwendet Next.js App Router, React, TypeScript, Tailwind CSS, Zustand und SQLite. Oberfläche und API-Routen liegen in `app/`, gemeinsame UI in `components/`, Verarbeitung und Speicherung in `lib/`, Regressionstests in `tests/`.

Vor Next.js-Änderungen die mit der installierten Version ausgelieferten Guides unter `node_modules/next/dist/docs/` und [AGENTS.md](AGENTS.md) lesen. Für Fehlerberichte bitte Schritte, erwartetes Verhalten und relevante Fehlermeldungen angeben – ohne API-Schlüssel oder private Gesprächsinhalte.

### Profile und Modellvergleich

In der KI-Steuerung speichert **Als Profil sichern** eine benannte Kopie der Modellwahl, der Standardzugänge, des Ausweichwegs und der Prüfqualität. Schlüssel bleiben in den Servereinstellungen. Das Profil kann auf der Startseite für eine neue Folge gewählt oder in der Administration einer bestehenden Folge zugewiesen werden. Das Löschen eines Profils verändert frühere Folgen nicht. Ohne Profil gilt weiterhin die globale Auswahl. Die optionale Regel für rechtliche und wissenschaftliche Aussagen erhöht die Prüftiefe und kann das Modell für die gesamte Recherchegruppe wechseln. Die Kostenbremse hat Vorrang.

Für Gewichtung, Sprecherzuordnung, Einordnung und Übersicht stehen zusätzlich GPT-6 Luna, Gemini 3.1 Flash-Lite und Ollama zur Wahl. Cloud-Anbieter erhalten den jeweiligen Auftrag samt Gesprächskontext. Der OpenAI-Key steht in den Einstellungen (ersatzweise `OPENAI_API_KEY`), `GEMINI_API_KEY` kommt aus der lokalen Umgebung. Für Ollama das installierte Modell aus `ollama list` eintragen. Der Server verbindet sich mit `127.0.0.1:11434`. Die Verfügbarkeit eines Modells zeigt sich beim Aufruf. API-Kosten sind Schätzungen.

Unter **Administration → Modellvergleich** prüft jedes Modell dieselben sechs synthetischen Aussagenpaare auf Dubletten. Das Starten eines Tests verbraucht bis zu sechs Aufrufe. Bei OpenAI Decisions zählt eine Wahrscheinlichkeit ab 0,9 als Treffer. Gespeicherte Testläufe lassen sich offline mit `node scripts/score-comparisons.cjs` erneut auswerten. Nur die Auswertung läuft ohne Modellzugriff.

Der optionale Schattenbetrieb vergleicht neue Aussagen mit einer früheren Aussage im selben Unterthema. Er gilt global, auch für profilgebundene Folgen. Die Stichprobe und das Aufruflimit pro Folge gelten unabhängig von manuellen Tests. Ein laufender Vergleich kann nach dem Abschalten noch fertig werden. Die lokale Tabelle `comparisons` speichert beide Texte und das Ergebnis separat. Beim Löschen der Folge werden zugehörige Vergleiche entfernt. Die Kosten dieser Experimente erscheinen separat im Modellvergleich. Sie fließen nicht in die Produktionskosten ein. Es werden keine Aussagen automatisch entfernt.
