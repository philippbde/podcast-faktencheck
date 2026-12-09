export type Verdict =
  | "true"
  | "partly"
  | "misleading"
  | "false"
  | "unsupported"
  | "pending"
  | "unchecked"
  | "not_checkable";

export type ClaimType =
  | "statistic"
  | "historical"
  | "scientific"
  | "quote"
  | "legal"
  | "opinion"
  | "forecast";

export interface Source {
  title: string;
  url: string;
  snippet?: string;
}

export interface Session {
  id: string;
  title: string;
  source: "demo" | "live" | "episode";
  sourceUrl: string | null;
  audioUrl: string | null;
  summary: string;
  status: "idle" | "running" | "done" | "error";
  createdAt: string;
  /** episode: "complete" = alles vorab, "follow" = Analyse folgt dem Player */
  mode: "complete" | "follow" | "live";
  /** Fortschrittstext, z. B. „Transkribiere …“ */
  progress: string;
  costUsd: number;
  /** Analyse ist bis zu dieser Sekunde gelaufen */
  analyzedUntil: number;
  /** Rechercheauftrag des Nutzers: Notizen, Titel, Links zur Sendung/Folge */
  contextNotes: string;
  /** Von Claude recherchiertes Kontext-Dossier (fließt in Gliederung und Faktencheck ein) */
  contextDossier: string;
  contextStatus: "" | "running" | "done" | "error";
  /** Kostenbremse: "on" = ab 2 $ Claude-Kosten wird sparsamer geprüft, "undone" = vom Nutzer zurückgenommen */
  throttle: "" | "on" | "undone";
}

export interface Speaker {
  id: string;
  label: string;
  name: string | null;
  color: number;
  /**
   * Nur bei Stimmen aus einer späteren Live-Verbindung (Weiter mithören): Vermutung der KI,
   * dass es dieselbe Person ist wie dieser frühere Sprecher. "" = vom Nutzer verworfen.
   */
  guess?: string | null;
}

export interface Segment {
  id: string;
  speakerId: string;
  start: number;
  end: number;
  text: string;
}

export interface Topic {
  id: string;
  title: string;
  summary: string;
  position: number;
}

export interface Aspect {
  id: string;
  topicId: string;
  title: string;
  summary: string;
  position: number;
}

export interface Claim {
  id: string;
  aspectId: string;
  text: string;
  quote: string;
  speakerId: string;
  start: number;
  segmentId: string | null;
  type: ClaimType;
  checkworthiness: number;
  verdict: Verdict;
  confidence: number | null;
  reasoning: string;
  /** Kernerkenntnis der Prüfung in einem Satz – das, was tatsächlich stimmt */
  finding: string;
  sources: Source[];
  checkedAt: string | null;
  position: number;
}

export interface Snapshot {
  session: Session;
  speakers: Speaker[];
  segments: Segment[];
  topics: Topic[];
  aspects: Aspect[];
  claims: Claim[];
  /** Live: der gerade gesprochene, noch nicht fertige Satz (nicht gespeichert) */
  interim?: { text: string; speakerId: string | null } | null;
  /** Zusammengelegte Sprecher: alte ID → Ziel-ID (damit Live-Audio richtig zugeordnet wird) */
  speakerAliases?: Record<string, string>;
}

export type Op =
  | { type: "add_segment"; segment: Segment }
  | { type: "add_topic"; topic: Topic }
  | { type: "add_aspect"; aspect: Aspect }
  | { type: "add_claim"; claim: Claim }
  | { type: "rename"; kind: "topic" | "aspect"; id: string; title: string }
  | { type: "update_summary"; kind: "session" | "topic" | "aspect"; id: string; summary: string }
  | { type: "merge_topics"; from: string; into: string }
  | { type: "move_aspect"; aspectId: string; topicId: string }
  | {
      type: "set_check";
      claimId: string;
      verdict: Verdict;
      confidence: number | null;
      reasoning: string;
      finding: string;
      sources: Source[];
      checkedAt: string | null;
    }
  | { type: "rename_speaker"; id: string; name: string }
  /** Mehrere erkannte Stimmen sind dieselbe Person */
  | { type: "merge_speakers"; from: string[]; into: string }
  | { type: "add_speaker"; speaker: Speaker }
  | { type: "speaker_guess"; id: string; guess: string | null }
  | { type: "interim"; text: string; speakerId: string | null }
  | { type: "session_meta"; patch: Partial<Pick<Session, "status" | "progress" | "costUsd" | "analyzedUntil" | "title" | "summary" | "contextNotes" | "contextDossier" | "contextStatus" | "throttle">>; error?: string };

export interface SessionListItem {
  session: Session;
  topicCount: number;
  claimCount: number;
  verdicts: Verdict[];
}
