@AGENTS.md

# Podcast-Faktencheck

Lokale Webapp (nur ein Nutzer, localhost:3000): Podcasts live (Browser-Tab-Audio) oder als Episode (RSS/MP3) transkribieren, das Gesagte als **Thema → Aspekt → Fakt** gliedern und Fakten mit Websuche prüfen. Die Oberfläche ist komplett auf Deutsch.

## Zusammenarbeit
- Der Nutzer möchte, dass Claude Setup und Befehle selbst ausführt. Erklärungen in einfachem Deutsch, keine Terminal-Anleitungen.
- API-Keys nie im Chat erfragen oder ausgeben. Sie werden auf der Einstellungsseite eingetragen und liegen in `data/settings.json` (gitignored).
- Guthaben aufladen und Zahlungen übernimmt der Nutzer.

## Betrieb
- Node liegt unter `~/.local/node`: `export PATH="$HOME/.local/node/bin:$PATH"`
- Dev-Server (Port 3000) startet der Nutzer selbst mit der App `~/Applications/Faktencheck.app` (öffnet auch den Browser). Beenden der App stoppt den Server. Dahinter steckt der launchd-Dienst `de.faktencheck.devserver` (Plist in `~/Library/Application Support/Faktencheck/`, kein Autostart beim Login, Neustart nach Absturz). Log `~/Library/Logs/podcast-faktencheck.log`. Neustart bei laufendem Dienst: `launchctl kickstart -k gui/$(id -u)/de.faktencheck.devserver`. Nie selbst aus einer Sitzung starten, denn T3 beendet solche Prozesse beim Schließen der Sitzung. Läuft der Dienst nicht, den Nutzer bitten, die App zu öffnen. Typprüfung: `npx tsc --noEmit`
- Daten: SQLite über `node:sqlite` in `data/app.db`. Schemaänderungen gehören in `migrate()` in `lib/db.ts` (läuft einmal pro Modul-Load, weil der DB-Handle auf `globalThis` gecacht wird).
- Die Demo-Folge (`lib/seed.ts`) ist für UI-Tests da und kann zurückgesetzt werden. Testfolgen danach wieder löschen.

## Architektur (Kern)
- `lib/deepgram.ts`: Transkription mit Sprechererkennung (live per WebSocket, Episoden vorab)
- `lib/pipeline.ts`: Runner pro Folge. Analysefenster `WINDOW` (live 25 s, die erste Gliederung nach 12 s), Faktencheck-Queue, Kostenbuchung, Rechercheauftrag (`startResearch`), Aktivität (`getActivity`), eigene Prüfaufträge aus dem Transkript (`addUserClaim`: Aspekt der nächsten erkannten Aussage, sonst Thema „Von dir hinzugefügt“; Feld `byUser`), Einwand des Nutzers (`noteClaim`, Feld `userNote`). Präzisiert ein Sprecher später einen Fakt, schärft die Gliederung ihn über `claim_updates` nach (Op `update_claim`) und er wird neu geprüft. Fakten stehen als Sachaussage im Text, nicht als „X sagt, …“. Bei einer erneuten Prüfung bleibt der letzte Befund samt Quellen sichtbar, bis ein neues Ergebnis da ist, und bleibt bei einem Fehlschlag erhalten
- `lib/claude.ts`: Gliederung mit Haiku (`MODEL_STRUCTURE`), Checks mit Sonnet/Opus samt `web_search`/`web_fetch`, Kontext-Dossier (`researchContext`, `contextBlock`). Fehlertexte für Nutzer kommen aus `friendlyError`
- `lib/claude-cli.ts`: Standardweg für alle Claude-Aufrufe ist das Claude-Abo (`useSubscription`, Standard an). Gliederung (Haiku, ohne Werkzeuge), Faktencheck und Recherche (WebSearch/WebFetch) laufen über `claude -p` mit `--json-schema`, ohne `ANTHROPIC_*`-Umgebung und in einem leeren Arbeitsordner, damit das Abo zahlt. Verbrauch wird mit „(Abo)“ und 0 $ gebucht. Faktenchecks über das Abo laufen immer mit Opus und `effort: high` (gründliche Recherche, bis 12 min), außer bei aktiver Kostenbremse; über die API bleibt es bei Sonnet/Opus nach Einstellung und sparsamer Suche. Die Prüfung sucht erst die gemeinte, stärkste plausible Lesart der Aussage und prüft dann diese Der Anthropic-API-Key ist optional: Nur wenn einer hinterlegt ist, übernimmt die API bei einem Fehlschlag (Limit, nicht angemeldet). `claudeReady()` in `lib/settings.ts` prüft, ob Claude erreichbar ist
- Baum-Operationen (`lib/types.ts` Op, `lib/tree.ts` applyOp) gehen per SSE an den Client (zustand-Store `lib/store.ts`). IDs bleiben stabil, Fakten und Checks überleben Umbenennen und Zusammenlegen
- Sprecher-Merge über `speakers.alias_of`. Deepgram-Nummern werden live auf die Zielperson umgeleitet. Einzelne Absätze lassen sich im Transkript per Klick auf den Namen umhängen (`manual_speaker_id`, Op `set_segment_speaker`), die Fakten des Absatzes folgen. Die KI legt Stimmen mit verschiedenen Namen nicht selbst zusammen, sondern schlägt es vor (`guess`)
- Live-Diarisierung: `smoothSpeakers` in `lib/deepgram.ts` hängt nur eingeklemmte 1–2-Wort-Schnipsel (nahtlos, danach spricht wieder die vorige Stimme) zurück. Ein längerer Sprachwechsel (≥ 4 Wörter, Feld `language` bei `language=multi`) beginnt einen neuen Abschnitt. Kein Audio-Mitschnitt
- Einspieler (O-Töne): Segment-Art `clip` mit `quoted` (zitierte Person), erkannt von der Gliederung oder im Transkript per Klick auf den Namen → „Einspieler“. Angezeigt wird dann die zitierte Person (`segmentSpeakerLabel`); eine reine Einspieler-Stimme heißt „Einspieler“ und wird nie einem Gesprächspartner zugeordnet
- Mithören läuft in einem eigenen Fenster `public/aufnahme.html` (statisch, ohne Next/HMR, übersteht Umbauten der App; puffert bei Serverausfall und schickt mit dem WebM-Kopf neu an). Status per BroadcastChannel an die App (`lib/tabRemote.ts`)
- Podcast-Tab steuern (Pause, Spulen, Autopause bei Abbruch) nur mit der Chrome-Erweiterung in `extension/` (einmal als entpackte Erweiterung laden). `bridge.js` verbindet localhost:3000 per postMessage, `media.js` steuert `<audio>/<video>` im Podcast-Tab
- Die UI zoomt über Folge → Thema → Aspekt → Fakt. Die Live-/Stöbern-Ansicht steckt in `components/Levels.tsx`, die Overlays (Verbrauch, Aktivität, Sprecher, Kontext) in `components/Overlays.tsx`
- „Statistiken für Nerds“ (`components/NerdStats.tsx`, Taste N oder Menü „…“): Diagnose-Einblendung, pollt `/api/sessions/[id]/debug` (`debugInfo` in `lib/pipeline.ts`) jede Sekunde. Zähler im Speicher in `lib/debugstats.ts` (Claude-Aufrufe mit Dauer und API/Abo, Gliederungsläufe, Audio, Ops), Deepgram-Zähler in `DeepgramLive.stats`, Browser-Zähler `sseStats` in `lib/session-events.ts`
- Die Ergebnisse von Checks zeigen zuerst die Erkenntnis (`finding`), danach die Behauptung

## Bekannte Grenzen
- Manche Sender sperren `web_fetch` (z. B. deutschlandfunk.de, Fehler `url_not_allowed`). Dann Shownotes als Text in den Kontext kopieren.
- Limits im Verbrauchs-Tab (`lib/limits.ts`): Anthropic-Rate-Limits werden aus den Antwort-Headern mitgelesen (bei fehlenden Daten eine Mini-Anfrage mit 1 Token). Das Anthropic-Guthaben gibt die API nicht heraus. Das Deepgram-Guthaben braucht einen Key mit der Rolle Admin/Owner.
- Prüfstufen (`components/CheckLevel.tsx`): Nichts, Das Wichtigste (0,75), Viel (0,6), Alles Prüfbare. Senkt man die Schwelle, werden die Checks rückwirkend nachgeholt.
