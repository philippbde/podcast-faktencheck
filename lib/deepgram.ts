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
const COMMON = { model: "nova-3", language: "multi", smart_format: "true", punctuate: "true", diarize: "true" };

/** Ungefähre Kosten (USD/Minute) für die Kostenanzeige. */
export const DEEPGRAM_USD_PER_MIN = { prerecorded: 0.0052, streaming: 0.0078 };

function key() {
  const k = getSettings().deepgramKey;
  if (!k) throw new Error("Kein Deepgram-API-Key hinterlegt (Einstellungen).");
  return k;
}

interface DgWord {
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
  const qs = new URLSearchParams(COMMON);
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
  const qs = new URLSearchParams(COMMON);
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

/**
 * Live-Verbindung: nimmt fortlaufende WebM/Opus-Stücke aus dem Browser entgegen
 * und liefert fertige Abschnitte mit Sprecher.
 */
export class DeepgramLive {
  private ws: WebSocket;
  private queue: ArrayBuffer[] = [];
  private open = false;
  private keepAlive: ReturnType<typeof setInterval>;
  private pending: DgWord[] = [];
  /** Zuletzt ausgegebenes Wort: Bezug für die Sprecher-Glättung am Anfang des nächsten Stücks. */
  private lastOut?: DgWord;
  closed = false;
  startedAt = Date.now();
  /** Für „Statistiken für Nerds“ */
  stats = { msgs: 0, finals: 0, interims: 0, utteranceEnds: 0, lastMsgAt: 0, sentChunks: 0, keepAlives: 0 };
  get isOpen() {
    return this.open;
  }
  get queued() {
    return this.queue.length;
  }
  get pendingWords() {
    return this.pending.length;
  }

  constructor(
    private onSegments: (segs: RawSegment[]) => void,
    private onError: (msg: string) => void,
    private onInterim?: (text: string, speaker: number | null) => void,
  ) {
    // utterance_end_ms setzt interim_results voraus; nur bestätigte Wörter werden gespeichert.
    const qs = new URLSearchParams({ ...COMMON, interim_results: "true", endpointing: "100", utterance_end_ms: "1500" });
    this.ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${qs}`, ["token", key()]);
    this.ws.binaryType = "arraybuffer";
    this.ws.onopen = () => {
      this.open = true;
      for (const b of this.queue) this.ws.send(b);
      this.queue = [];
    };
    this.ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      this.stats.msgs++;
      this.stats.lastMsgAt = Date.now();
      let msg: { type?: string; is_final?: boolean; speech_final?: boolean; channel?: { alternatives?: { words?: DgWord[] }[] }; description?: string };
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === "Results") {
        const words = msg.channel?.alternatives?.[0]?.words ?? [];
        if (msg.is_final) {
          this.stats.finals++;
          this.pending.push(...words);
          // Abgeschlossene Aussagen sofort freigeben, die laufende bleibt offen und wächst weiter.
          this.flushClosed();
          this.showInterim([]);
        } else {
          this.stats.interims++;
          this.showInterim(words);
        }
      } else if (msg.type === "UtteranceEnd") {
        this.stats.utteranceEnds++;
        this.flush();
      } else if (msg.type === "Error") {
        this.onError(msg.description ?? "Deepgram-Fehler");
      }
    };
    // Fehler meldet onclose (mit verständlicherem Text), sonst käme die Meldung doppelt.
    this.ws.onerror = () => console.warn("[deepgram] WebSocket-Fehler");
    this.ws.onclose = (ev) => {
      this.flush();
      this.closed = true;
      clearInterval(this.keepAlive);
      if (ev.code === 1000 || ev.code === 1005) return;
      this.onError(
        this.open
          ? `Die Verbindung zu Deepgram ist abgerissen (${ev.code}). Mit „Weiter mithören“ geht es weiter.`
          : "Deepgram hat die Live-Verbindung abgelehnt. Bitte den Deepgram-Key in den Einstellungen prüfen.",
      );
    };
    this.keepAlive = setInterval(() => {
      if (!this.open) return;
      this.stats.keepAlives++;
      this.ws.send(JSON.stringify({ type: "KeepAlive" }));
    }, 8000);
  }

  /** Laufende Aussage (bestätigt + vorläufig) als Zwischenstand anzeigen. */
  private showInterim(tentative: DgWord[]) {
    const all = [...this.pending, ...tentative];
    const text = all.map((w) => w.punctuated_word ?? w.word).join(" ");
    const speakers = new Set(all.map((w) => w.speaker ?? null));
    this.onInterim?.(text, speakers.size === 1 ? all[0]?.speaker ?? null : null);
  }

  /** Alle Aussagen bis auf die letzte (noch laufende) freigeben. */
  private flushClosed() {
    const groups = groupWords(smoothSpeakers(this.pending, this.lastOut));
    // Ein möglicher Ausreißer am Ende entscheidet sich erst mit dem nächsten Wort:
    // so lange auch den Abschnitt davor zurückhalten, damit er nicht abgeschnitten wird.
    const last = groups.at(-1);
    const prevLast = groups.at(-2)?.at(-1);
    const hold = last && prevLast && blipAt(last, 0, last.length - 1, prevLast) ? 2 : 1;
    if (groups.length <= hold) return;
    this.pending = groups.splice(-hold).flat();
    this.lastOut = groups.at(-1)!.at(-1);
    this.onSegments(groups.map(toSegment));
  }

  private flush() {
    this.onInterim?.("", null);
    if (!this.pending.length) return;
    const segs = wordsToSegments(this.pending, this.lastOut);
    this.lastOut = this.pending.at(-1);
    this.pending = [];
    this.onSegments(segs);
  }

  send(chunk: ArrayBuffer) {
    if (this.closed) return;
    this.stats.sentChunks++;
    if (this.open) this.ws.send(chunk);
    else this.queue.push(chunk);
  }

  /** Beim Verbindungswechsel bestätigte Wörter behalten; beim Löschen nichts mehr zustellen. */
  cancel(preservePending = false) {
    if (preservePending) this.flush();
    this.closed = true;
    this.open = false;
    this.queue = [];
    this.pending = [];
    clearInterval(this.keepAlive);
    this.ws.onopen = null;
    this.ws.onmessage = null;
    this.ws.onclose = null;
    this.ws.close();
  }

  /** Beendet den Stream sauber: Deepgram liefert noch alle ausstehenden Ergebnisse und schließt dann selbst. */
  finish(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.open) this.ws.send(JSON.stringify({ type: "CloseStream" }));
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        if (!this.closed) this.ws.close();
        resolve();
      }, 60_000);
      this.ws.addEventListener("close", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}
