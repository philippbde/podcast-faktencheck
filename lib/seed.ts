import { deleteSession, db } from "./db";
import dump from "./demo-episode.json";
import type { Session, Source, TopicAssessment, Verdict } from "./types";

export const DEMO_ID = "demo";

/** Eine vorbereitete Folge als Startpunkt: volle Analyse, lokal gespeicherter Ton, keine API-Aufrufe. */
interface DemoSpeaker {
  id: string;
  label: string;
  name: string | null;
  color: number;
  aliasOf: string | null;
  guess: string | null;
}

interface DemoSegment {
  id: string;
  speakerId: string;
  sourceSpeakerId: string;
  manualSpeakerId: string | null;
  start: number;
  end: number;
  text: string;
  kind: string;
  quoted: string | null;
  words: number[] | null;
}

interface DemoClaim {
  id: string;
  aspectId: string;
  researchGroup: string | null;
  text: string;
  quote: string;
  speakerId: string;
  sourceSpeakerId: string;
  manualSpeakerId: string | null;
  start: number;
  segmentId: string | null;
  type: string;
  checkworthiness: number;
  verdict: Verdict;
  confidence: number | null;
  reasoning: string;
  finding: string;
  sources: Source[];
  checkedAt: string | null;
  position: number;
  byUser?: boolean;
  aside?: boolean;
  userNote?: string;
}

interface DemoContext {
  ownerId: string;
  researchGroup: string | null;
  at: number;
  text: string;
  centralClaimId: string | null;
  current: boolean;
}

interface DemoDump {
  mode: Session["mode"];
  title: string;
  sourceUrl: string | null;
  audioUrl: string;
  audioFile: string;
  summary: string;
  profile: string;
  overview: Session["overview"] | null;
  analyzedUntil: number;
  reviewedUntil: number;
  speakers: DemoSpeaker[];
  segments: DemoSegment[];
  topics: { id: string; title: string; summary: string; position: number }[];
  aspects: { id: string; topicId: string; title: string; summary: string; position: number }[];
  claims: DemoClaim[];
  contexts: DemoContext[];
  assessments: { ownerId: string; researchGroup: string | null; data: Omit<TopicAssessment, "ownerId" | "researchGroup"> }[];
}

const D = dump as unknown as DemoDump;

export function seedDemo(id = DEMO_ID) {
  // Auch ein Zurücksetzen soll immer denselben Stand ergeben.
  deleteSession(id);

  const d = db();
  const now = new Date().toISOString();
  d.exec("BEGIN IMMEDIATE");
  try {
    d.prepare(
      `INSERT INTO sessions (id,title,source,source_url,audio_url,summary,status,created_at,mode,progress,cost_usd,analyzed_until,reviewed_until,profile,overview,audio_file,context_status,throttle,current_topic_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      D.title,
      "demo",
      D.sourceUrl,
      D.audioUrl,
      D.summary,
      "done",
      now,
      D.mode ?? "follow",
      "",
      0,
      D.analyzedUntil,
      D.reviewedUntil,
      D.profile,
      D.overview ? JSON.stringify(D.overview) : "",
      "",
      "",
      "",
      D.topics[0]?.id ?? null,
    );

    const speaker = d.prepare("INSERT INTO speakers (id,session_id,label,name,color,alias_of,guess) VALUES (?,?,?,?,?,?,?)");
    for (const x of D.speakers) speaker.run(x.id, id, x.label, x.name, x.color, x.aliasOf, x.guess);

    const segment = d.prepare(
      `INSERT INTO segments (id,session_id,speaker_id,source_speaker_id,manual_speaker_id,kind,quoted,start,end,text,words)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const x of D.segments)
      segment.run(x.id, id, x.speakerId, x.sourceSpeakerId, x.manualSpeakerId, x.kind, x.quoted, x.start, x.end, x.text, x.words?.length ? JSON.stringify(x.words) : null);

    const topic = d.prepare("INSERT INTO topics (id,session_id,title,summary,position) VALUES (?,?,?,?,?)");
    for (const x of D.topics) topic.run(x.id, id, x.title, x.summary, x.position);

    const aspect = d.prepare("INSERT INTO aspects (id,session_id,topic_id,title,summary,position) VALUES (?,?,?,?,?,?)");
    for (const x of D.aspects) aspect.run(x.id, id, x.topicId, x.title, x.summary, x.position);

    const claim = d.prepare(
      `INSERT INTO claims (id,session_id,aspect_id,research_group,text,quote,speaker_id,source_speaker_id,manual_speaker_id,start,segment_id,type,checkworthiness,verdict,confidence,reasoning,finding,sources,checked_at,position,by_user,aside,user_note)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const x of D.claims)
      claim.run(
        x.id, id, x.aspectId, x.researchGroup, x.text, x.quote, x.speakerId, x.sourceSpeakerId, x.manualSpeakerId, x.start,
        x.segmentId, x.type, x.checkworthiness, x.verdict, x.confidence, x.reasoning, x.finding, JSON.stringify(x.sources),
        x.checkedAt, x.position, x.byUser ? 1 : 0, x.aside ? 1 : 0, x.userNote ?? "",
      );

    const context = d.prepare(
      `INSERT INTO conversation_contexts (session_id,owner_id,research_group,at,text,central_claim_id,current)
       VALUES (?,?,?,?,?,?,?)`,
    );
    for (const x of D.contexts) context.run(id, x.ownerId, x.researchGroup ?? "", x.at, x.text, x.centralClaimId, Number(x.current));

    const assessment = d.prepare("INSERT INTO topic_assessments (session_id,owner_id,research_group,data) VALUES (?,?,?,?)");
    for (const x of D.assessments) assessment.run(id, x.ownerId, x.researchGroup ?? "", JSON.stringify(x.data));

    d.exec("COMMIT");
  } catch (error) {
    d.exec("ROLLBACK");
    throw error;
  }
}
