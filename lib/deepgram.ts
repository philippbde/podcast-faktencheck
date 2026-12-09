import { getSettings } from "./settings";

/** Ein transkribierter Abschnitt, unabhängig vom Anbieter. */
export interface RawSegment {
  speaker: number;
  start: number;
  end: number;
  text: string;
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
}

/** Wörter zu Abschnitten pro Sprecherwechsel bzw. Satzende nach spätestens ~25 s zusammenfassen. */
export function wordsToSegments(words: DgWord[]): RawSegment[] {
  const out: RawSegment[] = [];
  let cur: RawSegment | null = null;
  for (const w of words) {
    const sp = w.speaker ?? 0;
    const txt = w.punctuated_word ?? w.word;
    const tooLong = cur && w.start - cur.start > 25 && /[.!?]$/.test(cur.text);
    if (!cur || cur.speaker !== sp || tooLong || w.start - cur.end > 2.5) {
      if (cur) out.push(cur);
      cur = { speaker: sp, start: w.start, end: w.end, text: txt };
    } else {
      cur.text += ` ${txt}`;
      cur.end = w.end;
    }
  }
  if (cur) out.push(cur);
  return out;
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
  closed = false;
  startedAt = Date.now();

  constructor(
    private onSegments: (segs: RawSegment[]) => void,
    private onError: (msg: string) => void,
    private onInterim?: (text: string, speaker: number | null) => void,
  ) {
    // utterance_end_ms setzt interim_results voraus; Zwischenstände werden unten ignoriert (nur is_final zählt).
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
      let msg: { type?: string; is_final?: boolean; speech_final?: boolean; channel?: { alternatives?: { words?: DgWord[] }[] }; description?: string };
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === "Results") {
        const words = msg.channel?.alternatives?.[0]?.words ?? [];
        if (msg.is_final) this.pending.push(...words);
        if (msg.is_final && msg.speech_final) this.flush();
        else {
          // Zwischenstand: fertige, aber noch nicht abgeschlossene Wörter + vorläufige Wörter
          const all = msg.is_final ? this.pending : [...this.pending, ...words];
          const text = all.map((w) => w.punctuated_word ?? w.word).join(" ");
          this.onInterim?.(text, all.at(-1)?.speaker ?? null);
        }
      } else if (msg.type === "UtteranceEnd") {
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
    this.keepAlive = setInterval(() => this.open && this.ws.send(JSON.stringify({ type: "KeepAlive" })), 8000);
  }

  private flush() {
    this.onInterim?.("", null);
    if (!this.pending.length) return;
    const segs = wordsToSegments(this.pending);
    this.pending = [];
    this.onSegments(segs);
  }

  send(chunk: ArrayBuffer) {
    if (this.closed) return;
    if (this.open) this.ws.send(chunk);
    else this.queue.push(chunk);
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
