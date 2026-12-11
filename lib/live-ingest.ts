import { db, getSnapshot, persistOp, recordUsage } from "./db";
import { DEEPGRAM_USD_PER_MIN, groupLiveWords, type DgWord, type RawSegment } from "./deepgram";
import { alignLive, ALIGNMENT_SECONDS, trimOverlap } from "./live-alignment";
import { resolveSpeaker } from "./tree";
import type { Segment, Snapshot } from "./types";

export type LiveBatch = { run: string; seq: number; words: DgWord[]; flush: boolean; duration?: number };

interface RunState {
  next: number;
  pending: DgWord[];
  before?: DgWord;
  staged: RawSegment[];
  offset?: number;
  floor?: number;
  mapped?: Record<number, string>;
  closed?: boolean;
}

export function liveRun(sid: string, run: string): RunState | undefined {
  const row = db().prepare("SELECT state FROM live_runs WHERE session_id = ? AND id = ?").get(sid, run);
  return row ? JSON.parse(row.state as string) : undefined;
}

function applyCorrections(sid: string, snapshot: Snapshot, corrections: Exclude<ReturnType<typeof alignLive>, undefined | "waiting">["corrections"], localSpeaker: (label: number) => string) {
  const d = db();
  const replaced = new Map<string, Segment[]>();
  for (const [segment, edits] of Map.groupBy(corrections, (edit) => edit.segment)) {
    if (snapshot.speakerAliases?.[segment.sourceSpeakerId ?? segment.speakerId]) continue;
    const words = segment.text.split(/\s+/);
    const parts: Segment[] = [];
    function add(from: number, through: number, speakerId: string, sourceSpeakerId: string) {
      if (from === through) return;
      parts.push({
        ...segment, id: from === 0 ? segment.id : `${segment.id}~${from}`, speakerId, sourceSpeakerId,
        start: segment.words![from], end: segment.words![through] ?? segment.end,
        text: words.slice(from, through).join(" "), words: segment.words!.slice(from, through),
      });
    }
    let from = 0;
    for (const edit of edits) {
      add(from, edit.from, segment.speakerId, segment.sourceSpeakerId ?? segment.speakerId);
      const source = typeof edit.target === "number" ? localSpeaker(edit.target) : edit.target;
      add(edit.from, edit.through, resolveSpeaker(snapshot, source), source);
      from = edit.through;
    }
    add(from, words.length, segment.speakerId, segment.sourceSpeakerId ?? segment.speakerId);
    d.prepare("DELETE FROM segments WHERE session_id = ? AND id = ?").run(sid, segment.id);
    for (const part of parts) {
      persistOp(sid, { type: "add_segment", segment: part });
      if (part.quoted) persistOp(sid, { type: "segment_kind", id: part.id, kind: part.kind ?? "conversation", quoted: part.quoted });
    }
    for (const claim of snapshot.claims.filter((c) => c.segmentId === segment.id)) {
      const quote = claim.quote.trim();
      const matches = quote ? parts.filter((part) => part.text.includes(quote)) : [];
      if (matches.length !== 1) continue;
      const part = matches[0];
      d.prepare(`UPDATE claims SET segment_id = ?, start = ?,
        speaker_id = COALESCE(manual_speaker_id, ?), source_speaker_id = ? WHERE session_id = ? AND id = ?`)
        .run(part.id, part.start, part.speakerId, part.sourceSpeakerId!, sid, claim.id);
    }
    replaced.set(segment.id, parts);
  }
  return replaced;
}

/** Sequenznummer und Transkript werden gemeinsam festgeschrieben, auch bei reiner Überlappung. */
export function saveLiveBatch(sid: string, batch: LiveBatch) {
  const d = db();
  d.exec("BEGIN IMMEDIATE");
  try {
    const snapshot = getSnapshot(sid)!;
    const state = liveRun(sid, batch.run) ?? { next: 0, pending: [], staged: [] };
    const previous = snapshot.segments;
    const appended: Segment[] = [];
    const speakers: Snapshot["speakers"] = [];
    const addedSpeakers = new Set(snapshot.speakers.map((speaker) => speaker.id));
    const localId = (label: number) => `${sid}_${batch.run}_sp${label}`;
    function localSpeaker(label: number) {
      const id = localId(label);
      if (addedSpeakers.has(id) || snapshot.speakerAliases?.[id]) return id;
      const n = addedSpeakers.size + (snapshot.mergedSpeakers?.length ?? 0);
      const speaker = {
        id, label: label < 0 ? "Unbekannte Stimme" : `Sprecher ${"ABCDEFGHIJKLMNOPQRSTUVWXYZ"[n % 26]}`, name: null, color: n % 4,
      };
      persistOp(sid, { type: "add_speaker", speaker });
      speakers.push(speaker);
      addedSpeakers.add(id);
      return id;
    }
    let replaced = new Map<string, Segment[]>();
    const finishing = batch.duration !== undefined;
    if (batch.seq >= state.next) {
      if (state.closed || batch.seq !== state.next) throw new Error("Unerwartete Reihenfolge der Live-Segmente.");
      const grouped = groupLiveWords([...state.pending, ...batch.words], state.before, batch.flush || finishing);
      state.pending = grouped.pending;
      state.before = grouped.before;
      state.staged.push(...grouped.segments);
      if (state.offset === undefined) {
        const last = previous.reduce((end, seg) => Math.max(end, seg.end), 0);
        const first = state.staged[0]?.start ?? 0;
        const span = (state.staged.at(-1)?.end ?? first) - first;
        const alignment = alignLive(previous, state.staged, finishing);
        const aligned = alignment === "waiting" ? undefined : alignment;
        const timedOut = alignment !== "waiting" && (span >= ALIGNMENT_SECONDS || (state.before?.end ?? 0) >= 2 * ALIGNMENT_SECONDS);
        if (aligned || !previous.length || finishing || timedOut) {
          state.offset = aligned?.offset ?? (previous.length ? last + 1 - first : 0);
          state.mapped = Object.fromEntries(aligned?.mapped ?? []);
          if (aligned) {
            state.staged = trimOverlap(state.staged, aligned.overlapWords);
            state.floor = last;
            replaced = applyCorrections(sid, snapshot, aligned.corrections, localSpeaker);
          }
        }
      }
      if (state.offset !== undefined) {
        // Auch wenn das erste neue Wort erst mit dem nächsten Paket kommt, bleibt der Anschluss monoton.
        if (state.floor !== undefined && state.staged.length) {
          state.offset = Math.max(state.offset, state.floor - state.staged[0].start);
          state.floor = undefined;
        }
        const offset = state.offset;
        for (const [index, raw] of state.staged.entries()) {
          const local = localId(raw.speaker);
          const sourceSpeakerId = snapshot.speakerAliases?.[local] ? local : state.mapped?.[raw.speaker] ?? localSpeaker(raw.speaker);
          const segment = {
            id: `${sid}_${batch.run}_${batch.seq}_${index}`, speakerId: resolveSpeaker(snapshot, sourceSpeakerId), sourceSpeakerId,
            start: raw.start + offset, end: raw.end + offset, text: raw.text, words: raw.words?.map((t) => t + offset),
          };
          persistOp(sid, { type: "add_segment", segment });
          appended.push(segment);
        }
        state.staged = [];
      }
      state.next++;
      if (finishing) {
        state.closed = true;
        const minutes = batch.duration! / 60;
        const usd = minutes * DEEPGRAM_USD_PER_MIN.streaming;
        recordUsage(sid, [{ purpose: "Transkription", service: "Deepgram", model: "Nova-3 live", quantity: minutes, unit: "Minuten", usd }]);
        d.prepare("UPDATE sessions SET cost_usd = cost_usd + ? WHERE id = ?").run(usd, sid);
      }
      d.prepare("INSERT OR REPLACE INTO live_runs (session_id, id, state) VALUES (?, ?, ?)").run(sid, batch.run, JSON.stringify(state));
    }
    d.exec("COMMIT");
    return { appended, speakers, replaced, closed: state.closed };
  } catch (error) {
    d.exec("ROLLBACK");
    throw error;
  }
}
