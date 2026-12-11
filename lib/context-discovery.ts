import type { Snapshot } from "./types";

/** Nur Suchhinweise übernehmen; die Erweiterung kennt den Wiedergabe-Tab, nicht die Audiofreigabe. */
export function formatTabContext(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const tab = value as Record<string, unknown>;
  // Auch ältere Clients können vollständige URLs mitsenden. Nur Titel und Host übernehmen.
  const title = typeof tab.title === "string"
    ? tab.title.replace(/https?:\/\/\S+/gi, "").trim().replace(/\s+/g, " ").slice(0, 500)
    : "";
  if (!title) return "";
  const site = typeof tab.site === "string" && /^[a-z0-9.-]{1,200}$/i.test(tab.site) ? tab.site : "";
  return site ? `Tabtitel: ${title}\nWebseite: ${site}` : `Tabtitel: ${title}`;
}

/** Ein Versuch pro Live-Folge; das gespeicherte Ergebnis verhindert Wiederholungen. */
export function discoveryNotes(s: Snapshot, final = false): string | null {
  if (s.session.source !== "live" || s.session.contextStatus || s.session.contextNotes || s.session.contextDossier) return null;
  const heard = s.segments.slice().sort((a, b) => a.start - b.start);
  const words = heard.reduce((n, seg) => n + seg.text.trim().split(/\s+/).filter(Boolean).length, 0);
  const minimumWords = s.session.tabContext ? 20 : 40;
  const minimumSeconds = s.session.tabContext ? 20 : 45;
  if (words < minimumWords || (!final && heard.reduce((n, seg) => n + seg.end - seg.start, 0) < minimumSeconds)) return null;
  return `Identifiziere die gehörte Podcast-Folge anhand des Intros und der Suchhinweise. ${s.session.tabContext ? `\n\nUnbestätigter Hinweis aus dem Wiedergabe-Tab (kann ein anderer als der geteilte Tab sein):\n${s.session.tabContext}\n\nSuche gezielt nach diesem Titel. Übernimm die Folge nur, wenn Vorstellung, Personen und Inhalt des Transkripts dazu passen.\n` : ""}Es kann Werbung oder Transkriptfehler enthalten; das Aufnahmedatum ist kein Beleg für das Veröffentlichungsdatum.\n\n${heard.map(seg => seg.text).join("\n").slice(0, 12000)}`;
}

/** Unklare Treffer dürfen weder als Erfolg gemeldet noch als Kontext übernommen werden. */
export function parseDiscovery(text: string, consultedUrls: Iterable<string> = []): { dossier: string; title: string } | null {
  // Die CLI kann vor der abschließenden Antwort einen Suchhinweis ausgeben.
  // Nur ein vollständiges Objekt akzeptieren, keine Fragmente oder zweite Antwort.
  const start = text.indexOf("{");
  if (start < 0) throw new Error("Die Folgenrecherche hat keine JSON-Antwort geliefert.");
  const result = JSON.parse(text.slice(start).trimEnd().replace(/\s*```$/, ""));
  if (!result || typeof result !== "object") throw new Error("Die Folgenrecherche hat kein gültiges Ergebnis geliefert.");
  if (result.status === "needs_link") return null;
  if (result.status !== "identified" || typeof result.title !== "string" || !result.title.trim() || typeof result.dossier !== "string" || !result.dossier.trim() || typeof result.url !== "string") throw new Error("Die Folgenrecherche hat kein gültiges Ergebnis geliefert.");
  const url = new URL(result.url);
  if (!["https:", "http:"].includes(url.protocol)) throw new Error("Ungültiger Quellenlink der Folgenrecherche.");
  const normalize = (value: string) => {
    try { const u = new URL(value); u.hash = ""; return u.href.replace(/\/$/, ""); } catch { return ""; }
  };
  if (![...consultedUrls].some(value => normalize(value) === normalize(url.href))) return null;
  return { title: result.title.trim(), dossier: `${result.dossier.trim()}\n\nEpisodenseite: ${url.href}` };
}
