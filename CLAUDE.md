@AGENTS.md

# Podcast-Faktencheck

Lokale Webapp (nur ein Nutzer, localhost:3000): Podcasts live (Browser-Tab-Audio) oder als Episode (RSS/MP3) transkribieren, das Gesagte als **Thema → Aspekt → Fakt** gliedern und Fakten mit Websuche prüfen. Die Oberfläche ist komplett auf Deutsch.

## Zusammenarbeit
- Der Nutzer möchte, dass Claude Setup und Befehle selbst ausführt. Erklärungen in einfachem Deutsch, keine Terminal-Anleitungen.
- API-Keys nie im Chat erfragen oder ausgeben. Sie werden auf der Einstellungsseite eingetragen und liegen in `data/settings.json` (gitignored).
- Guthaben aufladen und Zahlungen übernimmt der Nutzer.

## Betrieb
- Node liegt unter `~/.local/node`: `export PATH="$HOME/.local/node/bin:$PATH"`
- Dev-Server: `.claude/launch.json` → „faktencheck“ (Port 3000). Typprüfung: `npx tsc --noEmit`
- Daten: SQLite über `node:sqlite` in `data/app.db`. Schemaänderungen gehören in `migrate()` in `lib/db.ts` (läuft einmal pro Modul-Load, weil der DB-Handle auf `globalThis` gecacht wird).
- Die Demo-Folge (`lib/seed.ts`) ist für UI-Tests da und kann zurückgesetzt werden. Testfolgen danach wieder löschen.

## Architektur (Kern)
- `lib/deepgram.ts`: Transkription mit Sprechererkennung (live per WebSocket, Episoden vorab)
- `lib/pipeline.ts`: Runner pro Folge. Analysefenster `WINDOW` (live 40 s, die erste Gliederung nach 20 s), Faktencheck-Queue, Kostenbuchung, Rechercheauftrag (`startResearch`), Aktivität (`getActivity`)
- `lib/claude.ts`: Gliederung mit Haiku (`MODEL_STRUCTURE`), Checks mit Sonnet/Opus samt `web_search`/`web_fetch`, Kontext-Dossier (`researchContext`, `contextBlock`). Fehlertexte für Nutzer kommen aus `friendlyError`
- Baum-Operationen (`lib/types.ts` Op, `lib/tree.ts` applyOp) gehen per SSE an den Client (zustand-Store `lib/store.ts`). IDs bleiben stabil, Fakten und Checks überleben Umbenennen und Zusammenlegen
- Sprecher-Merge über `speakers.alias_of`. Deepgram-Nummern werden live auf die Zielperson umgeleitet
- Die UI zoomt über Folge → Thema → Aspekt → Fakt. Die Live-/Stöbern-Ansicht steckt in `components/Levels.tsx`, die Overlays (Verbrauch, Aktivität, Sprecher, Kontext) in `components/Overlays.tsx`
- Die Ergebnisse von Checks zeigen zuerst die Erkenntnis (`finding`), danach die Behauptung

## Bekannte Grenzen
- Manche Sender sperren `web_fetch` (z. B. deutschlandfunk.de, Fehler `url_not_allowed`). Dann Shownotes als Text in den Kontext kopieren.
- Prüfstufen (`components/CheckLevel.tsx`): Nichts, Das Wichtigste (0,75), Viel (0,6), Alles Prüfbare. Senkt man die Schwelle, werden die Checks rückwirkend nachgeholt.
