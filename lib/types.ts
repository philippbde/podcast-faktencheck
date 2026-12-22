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

/** Übersicht der Folge. Ihre Form richtet sich nach dem Gespräch (z. B. Kategorien eines Einordnungsspiels).
 * Urteile stehen nicht darin, sie kommen live aus den Fakten. */
export interface OverviewItem {
  /** Wer das vertritt (Namen aus dem Gespräch, „beide“ …) */
  who: string;
  /** Der Take, konkret benannt: worauf er sich bezieht, welche Position, welche Begründung */
  text: string;
  /** Kurze Originalstelle, an der er fällt */
  quote: string;
  segmentId: string | null;
  /** "take" = Einschätzung, These, Forderung, Prognose; "fact" = nötiger Hintergrund */
  kind: "take" | "fact";
  topicId: string | null;
  claimIds: string[];
}

export interface Overview {
  lead: string;
  /** Form der Übersicht in wenigen Wörtern, z. B. „Einordnungsspiel: big, medium, small deal“ */
  shape: string;
  sections: { title: string; note: string; items: OverviewItem[] }[];
  /** Stand der Urteile je Fakt, auf dem der Text beruht */
  basis: Record<string, Verdict>;
  /** Bis zu dieser Sekunde des Gesprächs reicht die Übersicht */
  through: number;
}

export interface Session {
  aiProfile?: import("./model-router").Profile;
  currentTopicId?: string;
  overview?: Overview;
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
  /** Bis hierhin hat der Kontrolldurchgang die Gliederung geprüft (Sekunden). */
  reviewedUntil?: number;
  /** Was für ein Gespräch das ist und was darin wesentlich ist (vom Kontrolldurchgang bestimmt). */
  profile?: string;
  /** Eigener Fokus des Nutzers; geht dem Profil vor und wird nie überschrieben. */
  focus?: string;
  /** Rechercheauftrag des Nutzers: Notizen, Titel, Links zur Sendung/Folge */
  contextNotes: string;
  /** Unbestätigter Suchhinweis aus dem Wiedergabe-Tab der Erweiterung. */
  tabContext?: string;
  /** Von Claude recherchiertes Kontext-Dossier (fließt in Gliederung und Faktencheck ein) */
  contextDossier: string;
  contextStatus: "" | "running" | "done" | "needs_link" | "error";
  /** Kostenbremse: "on" = ab 2 $ Claude-Kosten wird sparsamer geprüft, "undone" = vom Nutzer zurückgenommen */
  throttle: "" | "on" | "undone";
  /** Episoden: Sekunden, um die der Player dem Transkript voraus ist (z. B. vorgeschaltete Werbung). Playerzeit = Transkriptzeit + Versatz */
  audioOffset?: number;
  /** Episoden: MIME-Typ der lokal gespeicherten Folge ("" = keine). Player und Deepgram nutzen dann dieselbe Datei. */
  audioFile?: string;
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

/** clip = eingespielter O-Ton (Ausschnitt aus Anhörung, Interview, Rede …), nicht von den Gesprächspartnern gesprochen */
export type SegmentKind = "conversation" | "advertisement" | "disclaimer" | "clip";

export interface Segment {
  kind?: SegmentKind;
  /** Bei Einspielern: wer zu hören ist (z. B. „Jensen Huang“), sonst leer */
  quoted?: string;
  id: string;
  speakerId: string;
  /** Ursprüngliche erkannte Stimme; bleibt beim Zusammenlegen erhalten. */
  sourceSpeakerId?: string;
  /** Vom Nutzer für diesen Absatz festgelegte Person; hat Vorrang vor der Erkennung. */
  manualSpeakerId?: string;
  start: number;
  end: number;
  text: string;
  /** Startzeit jedes Worts (Sekunden, in der Reihenfolge von text.split(" ")), falls bekannt */
  words?: number[];
}

export interface TopicReview {
  statement: string;
  verdict: Verdict;
  finding: string;
  reasoning: string;
  sources: Source[];
  checkedAt: string | null;
}

/** Breiter Themenbereich der Folge, z. B. KI oder Finanzen. */
export interface Topic {
  historicalReviews?: TopicReview[];
  id: string;
  title: string;
  summary: string;
  position: number;
}

/** Unterthema zur Navigation innerhalb eines Themenbereichs. */
export interface Aspect {
  id: string;
  topicId: string;
  title: string;
  summary: string;
  position: number;
}

export interface Claim {
  /** Optionaler Titel eines konkreten Gesprächsthemas im Unterthema. Kein zusätzlicher Faktentyp. */
  researchGroup?: string;
  id: string;
  aspectId: string;
  text: string;
  quote: string;
  speakerId: string;
  /** Ursprüngliche erkannte Stimme; bleibt beim Zusammenlegen erhalten. */
  sourceSpeakerId?: string;
  /** Folgt der Nutzer-Zuordnung des Absatzes, aus dem der Fakt stammt. */
  manualSpeakerId?: string;
  start: number;
  segmentId: string | null;
  type: ClaimType;
  checkworthiness: number;
  /** Prüfauswahl der Decisions API auf derselben Skala; gilt nur, solange die Aufgabe „Aktiv“ ist. */
  checkScore?: number;
  /** Beiwerk: erfasst, aber eingeklappt und nicht automatisch geprüft. */
  aside?: boolean;
  verdict: Verdict;
  confidence: number | null;
  reasoning: string;
  /** Kernerkenntnis der Prüfung in einem Satz – das, was tatsächlich stimmt */
  finding: string;
  sources: Source[];
  checkedAt: string | null;
  /** Einwand oder Gegenquelle des Nutzers; fließt in die nächste Prüfung ein. */
  userNote?: string;
  /** Vom Nutzer im Transkript markiert statt automatisch erkannt. */
  byUser?: boolean;
  position: number;
}

/** ownerId identifies the aspect of a named group, otherwise the topic. */
export interface ConversationSubject {
  ownerId: string;
  researchGroup: string | null;
}

/** Einheitliches Lesemodell eines Gesprächsthemas für Ticker und Detailansichten.
 * Identität aus der bestehenden Gliederung, Kontext und Kernaussage sind Eigenschaften.
 */
export interface ConversationTopic extends ConversationSubject {
  topicId: string;
  title: string;
  context: string;
  central?: Claim;
  members: Claim[];
}

export interface ConversationContext extends ConversationSubject {
  at: number;
  text: string;
  centralClaimId: string | null;
  current: boolean;
}

/** Wie gut die geprüften Fakten die Einordnung der Gesprächspartner tragen. */
export type Support = "strong" | "partial" | "weak" | "contradicted" | "open";

/** Laufende Einordnung eines Gesprächsthemas: worauf der Beitrag hinauswill und ob die Fakten das tragen.
 * Die Urteile der einzelnen Fakten kommen immer live aus den Fakten. */
export interface TopicAssessment extends ConversationSubject {
  /** Die These, Einordnung oder Erklärung des Beitrags, nicht der wichtigste Einzelfakt */
  thesis: string;
  /** Argumentationslinie in kurzen Punkten, in der Reihenfolge des Gesprächs */
  points?: string[];
  /** "thesis" = eigene Einordnung der Gesprächspartner, "report" = reine Meldung ohne eigene Schlussfolgerung */
  kind: "thesis" | "report";
  who: string;
  /** Widerspruch oder Einschränkung innerhalb der Runde */
  thesisNote: string;
  support: Support;
  supportNote: string;
  /** Fakten, auf denen die These hauptsächlich beruht */
  keyClaimIds: string[];
  /** Stand der Urteile je Fakt, auf dem die Einordnung beruht */
  basis: Record<string, Verdict>;
  /** Bis zu dieser Sekunde des Gesprächs reicht sie */
  through: number;
  at: string;
  /** Neuer Stand ohne neue Fassung übernommen („Einordnung bei Bedarf“); wird am Ende des Gesprächsstrangs einmal neu geschrieben. */
  carried?: boolean;
}

export interface Snapshot {
  session: Session;
  assessments?: TopicAssessment[];
  speakers: Speaker[];
  mergedSpeakers?: Speaker[];
  segments: Segment[];
  topics: Topic[];
  contexts?: ConversationContext[];
  aspects: Aspect[];
  claims: Claim[];
  /** Live: der gerade gesprochene, noch nicht fertige Satz (nicht gespeichert) */
  interim?: { text: string; speakerId: string | null } | null;
  /** Zusammengelegte Sprecher: alte ID → Ziel-ID (damit Live-Audio richtig zugeordnet wird) */
  speakerAliases?: Record<string, string>;
}

export type Op =
  | { type: "topic_assessment"; assessment: TopicAssessment }
  | { type: "conversation_context"; context: ConversationContext }
  | { type: "claim_note"; claimId: string; note: string }
  | { type: "update_claim"; claimId: string; text: string; quote: string; checkworthiness: number }
  | { type: "add_segment"; segment: Segment }
  | { type: "segment_kind"; id: string; kind: SegmentKind; quoted?: string }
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
  | { type: "unmerge_speaker"; id: string }
  /** Einen einzelnen Absatz (samt seiner Fakten) einer Person zuordnen; null = wieder der Erkennung folgen */
  | { type: "set_segment_speaker"; segmentId: string; speakerId: string | null }
  | { type: "add_speaker"; speaker: Speaker }
  | { type: "speaker_guess"; id: string; guess: string | null }
  | { type: "interim"; text: string; speakerId: string | null }
  | { type: "session_meta"; patch: Partial<Pick<Session, "status" | "progress" | "costUsd" | "analyzedUntil" | "reviewedUntil" | "profile" | "focus" | "overview" | "title" | "summary" | "contextNotes" | "tabContext" | "contextDossier" | "contextStatus" | "throttle" | "currentTopicId" | "audioOffset" | "audioFile">>; error?: string };

export interface SessionListItem {
  session: Session;
  topicCount: number;
  claimCount: number;
  verdicts: Verdict[];
}
