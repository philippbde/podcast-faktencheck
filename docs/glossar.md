# Glossar für Podcast-Faktencheck

Beschlossen für [Issue #7](https://github.com/philippbde/podcast-faktencheck/issues/7). Ansichten und Überschriften verwenden möglichst kurze, beschreibende Wörter. Aktionen sagen, was passiert. Mehrere Wörter bleiben dort, wo sie für die Bedeutung nötig sind.

## Folge und Gespräch

| Begriff | Was damit gemeint ist | Bisher |
| --- | --- | --- | --- |
| **Folge → Thema → Unterthema → Aussage** | Die inhaltliche Gliederung. Eine Aussage kann sich als richtig, falsch oder nicht prüfbar herausstellen. | Episode/Folge, Themenbereich/Thema, Aspekt/Unterthema, Fakt/Aussage |
| **Gesprächsstrang** | Was im Gespräch zusammengehört, etwa die Antworten auf eine Interviewfrage. Das Sprungmenü „Gesprächsstränge“ in „Mitlesen“ führt zu diesen Stellen. | Gesprächsthema, Ticker-Karte, „Themen“ im Sprungmenü |
| **Weitere Aussagen** | Erfasste Aussagen, die für diese Folge weniger wichtig sind. Sie sind eingeklappt. Prüfbare Aussagen daraus lassen sich manuell prüfen. | Beiwerk |
| **Einspieler** | Ein von der Sendung eingespielter Ausschnitt, etwa ein Zitat aus einem anderen Interview. | Einspieler |
| **Mitlesen · Gliederung · Übersicht** | Die drei Ansichten. „Mitlesen“ folgt der gehörten Stelle, die Gliederung führt zu Themen und Aussagen, die Übersicht fasst die Folge zusammen. | Live/Live-Ticker · Stöbern · Übersicht |
| **Vorab · Beim Abspielen** | Bei einer Folge mit Player beginnt die Auswertung entweder für die ganze Folge oder folgt dem, was du anhörst. | Komplett analysieren · Mitlaufen |
| **Tab mithören** | Die App schreibt mit, sobald du den Ton eines anderen Tabs teilst. „Mithören einrichten“ öffnet den Ablauf, „Tab wählen und mithören“ startet die Freigabe und „Weiter mithören“ setzt sie fort. | Live mithören, Live starten, Aufnahme starten |

## Aussagen prüfen und Gesprächsstränge einordnen

| Begriff | Was damit gemeint ist | Bisher |
| --- | --- | --- | --- |
| **Faktencheck** | Die Prüfung einer Aussage anhand von Quellen. Aktionen heißen „Aussage prüfen“, „Aussagen prüfen“ oder „Erneut prüfen“. | Faktenprüfung, Thema prüfen, Einzeln prüfen |
| **Urteil** | Das Ergebnis als Etikett. **Stimmt · Teilweise richtig · Irreführend · Falsch · Unbelegt**. „Unbelegt“ heißt, dass die Recherche keine ausreichende Grundlage gefunden hat. | Stimmt · Teilweise · Irreführend · Falsch · Unbelegt |
| **Prüfstatus** | **Wird geprüft · Ungeprüft · Nicht prüfbar**. Die App vergibt beispielsweise für Meinungen und Prognosen kein Faktenurteil. | Dieselben Status, teils unter „Urteile“ zusammengefasst |
| **Prüfergebnis · Begründung · Quellen** | Der kurze Satz darüber, was die Recherche ergeben hat, die Erläuterung des Urteils und die verwendeten Belege. Der Balken heißt „Aussagen“, weil er auch ausstehende Prüfungen zählt. | Befund/Fakten · Begründung · Quellen |
| **Dein Hinweis** | Eigener Einwand, Kontext oder eine Quelle für die nächste Prüfung. | Dein Einwand, Einwand oder Quelle |
| **Einordnung** | Verdichtet den Gesprächsstrang und zeigt, wie gut die Grundlage den Schluss oder die Meldung stützt. Aktionen heißen „Einordnen“ und „Neu einordnen“. | These einordnen, Jetzt einordnen, Neu einordnen |
| **These · Meldung** | Eine Bewertung, Erklärung oder Schlussfolgerung aus dem Gespräch beziehungsweise das Wesentliche einer wiedergegebenen Meldung. Die hervorgehobene Einzelzeile in der Karte heißt **Zentrale Aussage**. | These des Beitrags · Kernaussage der Meldung; „Kernaussage“ auch für die Einzelzeile |
| **Grundlage** | Die Aussage, auf die sich die These oder Meldung stützt. Ihr eigenes Urteil zeigt, ob sie den Faktencheck besteht. | Trägt die These, tragender Fakt |
| **Beleglage** | Wie weit die bisher geprüften Aussagen die These oder Meldung stützen. **Gut gestützt · Mit Lücken · Kaum gestützt · Spricht dagegen · Noch offen**. „Spricht dagegen“ umfasst Befunde gegen den Schluss ebenso wie widerlegte Aussagen, auf denen er beruht. | These/„Tragen die Fakten die These?“; Gut gestützt · Teilweise gestützt · Kaum gestützt · Widerlegt · Noch offen |
| **Argumentation · Inhalt der Meldung** | Stichpunkte zu den Gründen und Schlüssen einer These beziehungsweise zu den wichtigsten Punkten der Meldung. | Argumentationslinie bei These und Meldung |

## Einstellungen und Abläufe

| Begriff | Was damit gemeint ist | Bisher |
| --- | --- | --- |
| **Prüfumfang** | Wie viele Aussagen die App automatisch prüft. **Manuell · Wichtiges · Erweitert · Alles Prüfbare**. „Wichtiges“ sind zentrale und zweifelhafte Aussagen. Prüfbare Aussagen unter „Weitere Aussagen“ lassen sich manuell prüfen. | Prüfstufe/Prüfumfang; Nichts · Das Wichtigste/Wichtigstes · Viel · Alles Prüfbare/Alles |
| **Kostenbremse** | Senkt den Aufwand für die automatische Auswertung einer Folge. | Kostenbremse |
| **Decisions** | Kurze Ja/Nein-Fragen an ein OpenAI-Modell, die nur steuern, was zuerst und wie gründlich geprüft wird. Aufgaben: **Prüfauswahl · Zweitmeinung · Quellenabdeckung · Einordnung bei Bedarf · Gemeinsam prüfen**, je **Aus · Beobachten · Aktiv**. | Einzelentscheidungen, Schattenbetrieb |
| **Gliederungsprüfung** | Prüft die Gliederung auf fehlende, doppelte und falsch eingeordnete Aussagen. Als Status etwa „Gliederung wird geprüft“. | Kontrollgang/Kontrolldurchgang |
| **Genauer gliedern · Zusammenführen** | Ergänzt übergangene Einzelheiten beziehungsweise legt zusammen, was inhaltlich zusammengehört. | Genauer gliedern · Zusammenführen |
| **Kontext zur Folge** | Angaben zur Sendung, Shownotes und Notizen. Die ergänzende Recherche erscheint als **Hintergrund zur Folge**. | Kontext/Kontext zur Folge, Dossier |
| **Gesprächsstil · Worauf soll die App achten?** | Die App beschreibt die Art des Gesprächs und was darin wichtig ist. Hier kannst du eigene Schwerpunkte setzen. | Gesprächsprofil · Fokus/„Was interessiert dich?“ |

## Für Issue #5

| Begriff | Was damit gemeint ist | Bisher |
| --- | --- | --- | --- |
| **Lücken und Widersprüche** | Belegte Stellen, an denen ein Schluss zu weit geht, etwas Wesentliches fehlt oder Aussagen einander widersprechen. | Knackpunkte |
| **Gegenposition** | Eine recherchierte andere Sicht mit Quelle. | Gegenposition |
| **Einwand im Gespräch** | Jemand aus der Runde widerspricht oder schränkt die These ein. | Im Gespräch widersprochen |
| **Gesprächsstil** | Etikett in der Kopfzeile, etwa „Gesprächsstil · Politisches Interview“. Führt zu „Kontext zur Folge“ und dem Feld für eigene Schwerpunkte. | Gelesen als |

| Etikett | Wann es passt | Bisheriger Arbeitstitel |
| --- | --- | --- |
| Einzelfall verallgemeinert | Aus einem einzelnen Beispiel wird eine allgemeine Regel abgeleitet. | Einzelfall verallgemeinert |
| Ursache nicht belegt | Das Gespräch nennt eine Ursache, ohne den Zusammenhang zu stützen. | Ursache nicht belegt |
| Zahl ohne Vergleich | Eine Bezugsgröße oder ein Vergleich fehlt, der für den Schluss nötig wäre. | Zahl ohne Vergleich |
| Schluss geht zu weit | Die genannten Belege reichen für einen engeren Schluss. | Schluss geht weiter als die Belege |
| Gegenposition verkürzt | Ein wesentlicher Teil der anderen Sicht fehlt. | Gegenposition verkürzt |
| Prognose ohne Begründung | Das Gespräch erklärt nicht, worauf eine Vorhersage beruht. | Prognose ohne Begründung |
| Frage nicht beantwortet | Die Antwort geht am Kern der belegten Frage vorbei. | Frage nicht beantwortet |
| Widerspricht früherer Aussage | Die beiden belegten Aussagen passen inhaltlich nicht zusammen. | Widerspricht früher Gesagtem |

## Betroffene Stellen

- Startseite, Folgenliste, Aufnahmesteuerung und Aufnahmefenster. Startmodi, Audiofreigabe und Fortsetzen mit denselben Begriffen benennen.
- Folgenansichten, Werkzeugleiste, Suche, Tastaturhilfe und Transkript. Navigationsbegriffe, Überschriften, Sprungmenüs, Leerzustände, Tooltips und zugängliche Beschriftungen angleichen.
- Gesprächskarten, Übersicht und Aussage-Details. Einordnung und Faktencheck an Überschriften, Urteilen, Prüfstatus, Aktionen, Fehlermeldungen und Hinweisen erkennbar machen.
- Einstellungen, Kontextfenster, Aktivität und Auswertung. Prüfumfang, Kostenbremse, Gliederungsaktionen und Gesprächsstil durchgängig benennen.
- Onboarding, README, CLAUDE.md und lesbarer Markdown-Export. Die Namen der Oberfläche übernehmen. Die technischen Bezeichner wie `claim`, `aspect` und `research_group` bleiben für die Arbeit im Code erhalten.
- Die vereinbarten Begriffe für die Argumentationshinweise in [Issue #5](https://github.com/philippbde/podcast-faktencheck/issues/5) festhalten.
