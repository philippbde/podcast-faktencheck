import fs from "node:fs";
import { getSettings } from "./settings";

/** Ein transkribierter Abschnitt, unabhängig vom Anbieter. */
export interface RawSegment {
  speaker: number;
  start: number;
  end: number;
  text: string;
  /** Startzeit jedes Worts (Sekunden) */
  words?: number[];
}

const BASE = "https://api.deepgram.com/v1/listen";
/** nova-3 mit language=multi: Deutsch und Englisch, auch gemischt. */
const COMMON = { model: "nova-3", language: "multi", smart_format: "true", punctuate: "true" };
const FILE_OPTIONS = { ...COMMON, diarize: "true" };

/** Ungefähre Kosten (USD/Minute) für die Kostenanzeige. */
export const DEEPGRAM_USD_PER_MIN = { prerecorded: 0.0052, streaming: 0.0078 };

function key() {
  const k = getSettings().deepgramKey;
  if (!k) throw new Error("Kein Deepgram-API-Key hinterlegt (Einstellungen).");
  return k;
}

export interface DgWord {
  word: string;
  punctuated_word?: string;
  start: number;
  end: number;
  speaker?: number;
  /** Bei language=multi: erkannte Sprache des Worts, z. B. "de" oder "en" */
  language?: string;
}

/** Sprechpause (Sekunden zwischen zwei Wörtern), ab der ein neuer Abschnitt beginnt. */
const PAUSE = 0.8;
/** Abschnitte mit weniger Wörtern trennt erst eine längere Stille (Sekunden) ab. */
const SHORT_WORDS = 3;
const LONG_PAUSE = 2;
/** Sicherheitsgrenzen für lange Monologe ohne Pause: ab 20 s am Satzende, spätestens nach 30 s. */
const SOFT_MAX = 20;
const HARD_MAX = 30;

/** Längste Wortfolge, die als Ausreißer der Sprechererkennung gilt. */
const BLIP_WORDS = 2;
/** Lücke (Sekunden), unter der ein Wort nahtlos am vorigen hängt. */
const TOUCH = 0.05;

/** Ist words[i..j] ein möglicher Ausreißer: kurz, andere Stimme, nahtlos am vorigen Wort? */
function blipAt(words: DgWord[], i: number, j: number, prev: DgWord | undefined) {
  const sp = words[i].speaker;
  return sp !== undefined && j - i + 1 <= BLIP_WORDS && prev?.speaker !== undefined && prev.speaker !== sp && words[i].start - prev.end < TOUCH;
}

/**
 * Deepgram schlägt live oft das letzte Wort eines Satzes („werden.“, „mal so,“) einer zweiten Stimme zu.
 * Umetikettiert wird nur ein eingeklemmter Schnipsel: höchstens zwei Wörter, nahtlos am vorigen Wort,
 * und danach spricht wieder dieselbe Stimme wie davor. Eine kurze Zwischenfrage, nach der die
 * andere Person weiterspricht oder die am Ende steht, bleibt unangetastet.
 * `before` ist das zuletzt schon ausgegebene Wort (live).
 */
export function smoothSpeakers(words: DgWord[], before?: DgWord): DgWord[] {
  const out = words.map((w) => ({ ...w }));
  let i = 0;
  while (i < out.length) {
    const sp = out[i].speaker;
    let j = i;
    while (j + 1 < out.length && out[j + 1].speaker === sp) j++;
    const prev = i > 0 ? out[i - 1] : before;
    const next = out[j + 1];
    if (blipAt(out, i, j, prev) && next?.speaker === prev!.speaker) {
      for (let k = i; k <= j; k++) out[k].speaker = prev!.speaker;
    }
    i = j + 1;
  }
  return out;
}

/** Wörter zu Aussagen gruppieren: neuer Abschnitt bei Sprecherwechsel oder Sprechpause. */
/** So viele Wörter am Stück muss eine neue Sprache tragen, damit sie einen Abschnitt beginnt. */
const LANG_RUN = 4;

/** Beginnt bei i ein längerer Abschnitt in einer anderen Sprache (z. B. ein englischer Einspieler)? */
function languageSwitch(words: DgWord[], i: number) {
  const prev = words[i - 1]?.language;
  const lang = words[i]?.language;
  if (!prev || !lang || prev === lang || i + LANG_RUN > words.length) return false;
  for (let k = i; k < i + LANG_RUN; k++) if (words[k].language !== lang) return false;
  return true;
}

function groupWords(words: DgWord[]): DgWord[][] {
  const out: DgWord[][] = [];
  let cur: DgWord[] = [];
  for (const [i, w] of words.entries()) {
    const first = cur[0];
    const last = cur.at(-1);
    // Fehlende Diarisierung ist keine Evidenz für Sprecher 0.
    const split =
      !!first &&
      !!last &&
      ((last.speaker ?? -1) !== (w.speaker ?? -1) ||
        languageSwitch(words, i) ||
        // Kurze Anläufe („Viel“, „also“) nicht als eigenen Abschnitt abtrennen, erst bei längerer Stille
        w.start - last.end >= (cur.length < SHORT_WORDS ? LONG_PAUSE : PAUSE) ||
        w.end - first.start > HARD_MAX ||
        (w.start - first.start >= SOFT_MAX && /[.!?…]["'»“”)]*$/.test(last.punctuated_word ?? last.word)));
    if (split) {
      out.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length) out.push(cur);
  return out;
}

function toSegment(ws: DgWord[]): RawSegment {
  return {
    speaker: ws[0].speaker ?? -1,
    start: ws[0].start,
    end: ws.at(-1)!.end,
    text: ws.map((w) => w.punctuated_word ?? w.word).join(" "),
    words: ws.map((w) => Math.round(w.start * 100) / 100),
  };
}

/** Leseabschnitte: eine Aussage pro Sprecher bis zur nächsten Sprechpause. */
export function wordsToSegments(words: DgWord[], before?: DgWord): RawSegment[] {
  return groupWords(smoothSpeakers(words, before)).map(toSegment);
}

/** Lokal gespeicherte Folge an Deepgram hochladen – dieselbe Datei, die auch der Player abspielt. */
export async function transcribeFile(file: string, type: string, signal?: AbortSignal): Promise<{ segments: RawSegment[]; duration: number }> {
  const qs = new URLSearchParams(FILE_OPTIONS);
  const body = await fs.openAsBlob(file, { type });
  const res = await fetch(`${BASE}?${qs}`, {
    method: "POST",
    headers: { Authorization: `Token ${key()}`, "Content-Type": type || "audio/mpeg" },
    body,
    signal,
  });
  if (!res.ok) throw new Error(`Deepgram-Fehler ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const words: DgWord[] = data?.results?.channels?.[0]?.alternatives?.[0]?.words ?? [];
  return { segments: wordsToSegments(words), duration: data?.metadata?.duration ?? 0 };
}

/** Vorab aufgenommene Datei per URL transkribieren (Deepgram lädt die Datei selbst). */
export async function transcribeUrl(url: string, signal?: AbortSignal): Promise<{ segments: RawSegment[]; duration: number }> {
  const qs = new URLSearchParams(FILE_OPTIONS);
  const res = await fetch(`${BASE}?${qs}`, {
    method: "POST",
    headers: { Authorization: `Token ${key()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
    signal,
  });
  if (!res.ok) throw new Error(`Deepgram-Fehler ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const words: DgWord[] = data?.results?.channels?.[0]?.alternatives?.[0]?.words ?? [];
  return { segments: wordsToSegments(words), duration: data?.metadata?.duration ?? 0 };
}

/** Prüft, ob der Key gültig ist. */
export async function testDeepgram(k: string) {
  const res = await fetch("https://api.deepgram.com/v1/projects", { headers: { Authorization: `Token ${k}` } });
  if (!res.ok) throw new Error(`Deepgram lehnt den Key ab (${res.status}).`);
}


export async function grantLiveToken(signal?: AbortSignal) {
  const res = await fetch("https://api.deepgram.com/v1/auth/grant", {
    method: "POST",
    headers: { Authorization: `Token ${key()}` },
    cache: "no-store",
    signal,
  });
  if (res.status === 403) return null;
  if (!res.ok) throw new Error(`Deepgram-Zugang fehlgeschlagen (${res.status}). Prüfe den API-Key in den Einstellungen.`);
  const { access_token } = await res.json();
  if (typeof access_token !== "string" || !access_token) throw new Error("Deepgram hat keinen temporären Zugang geliefert.");
  return { token: access_token, url: liveListenUrl() };
}

export function liveListenUrl() {
  const qs = new URLSearchParams({
    ...COMMON, diarize_model: "v1", interim_results: "true", endpointing: "500", utterance_end_ms: "1500",
  });
  return `wss://api.deepgram.com/v1/listen?${qs}`;
}

/** Bei laufender Aussage den letzten Abschnitt für den nächsten Wortblock aufheben. */
export function groupLiveWords(words: DgWord[], before: DgWord | undefined, flush: boolean) {
  const groups = groupWords(smoothSpeakers(words, before));
  const last = groups.at(-1);
  const prevLast = groups.at(-2)?.at(-1);
  const hold = last && prevLast && blipAt(last, 0, last.length - 1, prevLast) ? 2 : 1;
  const pending = flush ? [] : groups.splice(-hold).flat();
  return { pending, before: groups.at(-1)?.at(-1) ?? before, segments: groups.map(toSegment) };
}
