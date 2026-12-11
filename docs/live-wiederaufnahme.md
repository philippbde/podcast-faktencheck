# Live-Aufnahmen fortsetzen und Sprecher wiedererkennen

Ein Neustart des App-Servers unterbricht heute die laufende Transkription. Beginnt danach eine neue Deepgram-Verbindung, vergibt sie eigene Sprecherlabels. Wer nach einem Aussetzer zurückspult, kann dabei denselben Abschnitt zweimal erfassen. Am Anfang einer Aufnahme kommt es außerdem vor, dass zwei Personen dasselbe Label bekommen.

## App-Server neu starten

Das Aufnahmefenster verbindet sich direkt mit Deepgram Nova‑3 (mehrsprachig) und dem Streaming-Diarisierer v1. Der App-Server stellt für den Verbindungsaufbau ein Token mit 30 Sekunden Gültigkeit aus. Dafür benötigt der hinterlegte Deepgram-API-Key mindestens die Projektrolle Member. Lehnt Deepgram die Token-Ausstellung ab, kann das Aufnahmefenster bei einer lokal geöffneten App mit einem 30 Sekunden gültigen Einmalzugang über ein Relay verbinden. Das Relay läuft für die Dauer der Aufnahme unabhängig vom App-Server und hält den API-Key serverseitig. Es hält finale Transkriptsegmente bis zur Empfangsbestätigung vor und sendet sie nach einem Serverneustart in Reihenfolge erneut. Der Server bestätigt erst nach dem Speichern. Eine eindeutige ID je Segment verhindert, dass eine verlorene Bestätigung zu einem doppelten Eintrag führt. Beim Wiederanlauf setzt die Analyse am gespeicherten Fortschritt auf.

## Nach einer Unterbrechung zurückspulen

Bei einer neuen Deepgram-Verbindung sind Sprecherlabels zunächst nur innerhalb dieser Verbindung gültig. Die App sucht im gespeicherten Transkript nach drei aufeinanderfolgenden Gruppen von jeweils sechs Wörtern mit passendem Zeitversatz. Bei einem eindeutigen Treffer wartet sie auf das Ende der Überlappung. Ohne eindeutigen Anschluss nach 45 Sekunden Transkript hängt sie den Durchlauf als neuen Abschnitt an. Mehrere Treffer in derselben Reihenfolge ergeben einen Anker für die Zeitachse. Bei kurzen, wiederkehrenden Formulierungen oder mehreren gleich guten Treffern lässt die App den Überlappungsabgleich offen. Bei eindeutigem Treffer führt sie die überlappende Passage einmal und hängt den neu gesprochenen Abschnitt daran an.

Ein Transkripttreffer ist zugleich ein Hinweis auf die Sprecheridentität. Stimmen mehrere unabhängig zugeordnete Passagen überein, kann die App den vorhandenen Namen übernehmen. Bei widersprüchlichen Hinweisen bleibt die Zuordnung offen. Manuelle Namens- und Segmentkorrekturen haben Vorrang.

## Sprecher am Anfang korrigieren

Sprecherzuordnungen in den ersten 45 Sekunden bleiben für belegte Satzkorrekturen offen. Wenn der neue Durchlauf in einem überlappenden Abschnitt zuvor vermischte Stimmen auseinanderhält, kann die App die betroffenen Sätze einzeln neu zuordnen. Eine pauschale Umbenennung des alten Sprecherlabels würde auch Sätze außerhalb dieser Passage ändern. Wenn beide Durchläufe den Sprecherwechsel übersehen, bleibt die Stelle zur manuellen Korrektur offen. Der Abgleich verwendet finale Transkripte, Zeitmarken und Sprecherlabels. Er braucht keinen Audio-Mitschnitt.

## Abnahmeszenarien

- App-Server während eines Gesprächs neu starten. Das offene Aufnahmefenster liefert die Segmente nach der Rückkehr vollständig und genau einmal. Während derselben Deepgram-Verbindung behalten Sprecher ihre Zuordnung.
- Aufnahme unterbrechen, zurückspulen und mit neuer Verbindung fortsetzen. Die Passage erscheint einmal, die Zeitachse bleibt plausibel und bestätigte Sprecher werden wiedererkannt.
- Eine wiederkehrende Begrüßung oder widersprüchliche Sprecherhinweise einspeisen. Die App führt keine unsicheren Treffer automatisch zusammen.
- Einen Gesprächsanfang mit vermischten Stimmen erneut erfassen. Bei klareren Sprecherwechseln werden nur die belegten Sätze neu zugeordnet. Manuelle Korrekturen bleiben erhalten.
