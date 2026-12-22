import { z } from "zod";
import type { Spend } from "./claude";
import { LUNA } from "./models";
import { openaiKey } from "./settings";

/** Einzige Stelle, die die Decisions API von OpenAI aufruft: Fragen hinein, Wahrscheinlichkeiten heraus, kein Text. */

export type Question =
  | { type: "predicate"; name: string; instructions: string }
  | { type: "choice"; name: string; instructions: string; choices: { value: string; description?: string }[] };
export interface DecisionRequest { system: string; data: unknown; questions: Question[] }
/** Ja/Nein-Fragen liefern die Wahrscheinlichkeit für Ja, Auswahlfragen die je Antwort. */
export type Answer = { probability: number } | { choice: string; probabilities: Record<string, number> };

export const MAX_QUESTIONS = 400;
/** $ je 1 Mio. Tokens; die Ausgabe ist kostenlos. */
const PRICE = { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125 };

const p = z.number().min(0).max(1);
const AnswerZ = z.union([
  z.object({ type: z.literal("predicate"), name: z.string().nullish(), probability: p }),
  z.object({ type: z.literal("choice"), name: z.string().nullish(), choice: z.string(), probabilities: z.array(z.object({ value: z.string(), probability: p })) }),
]);
const n = z.number().nonnegative().catch(0);
const UsageZ = z.object({ input_tokens: n, input_tokens_details: z.object({ cached_tokens: n, cache_write_tokens: n }).partial().nullish() });

/** Ordnet Antworten über den Namen zu. Ablehnungen und Unlesbares fehlen einfach im Ergebnis. */
export function readAnswers(raw: unknown, questions: Question[]): Map<string, Answer> {
  const out = new Map<string, Answer>();
  if (!Array.isArray(raw)) return out;
  raw.forEach((item, i) => {
    const parsed = AnswerZ.safeParse(item);
    if (!parsed.success) return;
    const a = parsed.data;
    const question = a.name ? questions.find(x => x.name === a.name) : raw.length === questions.length ? questions[i] : undefined;
    if (!question || question.type !== a.type || out.has(question.name)) return;
    out.set(question.name, a.type === "predicate" ? { probability: a.probability }
      : { choice: a.choice, probabilities: Object.fromEntries(a.probabilities.map(x => [x.value, x.probability])) });
  });
  return out;
}

export function decisionSpend(usage: unknown, durationMs: number): Spend {
  const u = UsageZ.catch({ input_tokens: 0 }).parse(usage);
  const cacheRead = u.input_tokens_details?.cached_tokens ?? 0;
  const cacheWrite = u.input_tokens_details?.cache_write_tokens ?? 0;
  const input = Math.max(0, u.input_tokens - cacheRead - cacheWrite);
  return { service: "OpenAI", model: LUNA, via: "API", input, output: 0, cacheRead, cacheWrite, tokens: u.input_tokens,
    tokensUsd: (input * PRICE.input + cacheRead * PRICE.cacheRead + cacheWrite * PRICE.cacheWrite) / 1e6,
    searches: 0, searchUsd: 0, turns: 1, request: { model: LUNA, durationMs } };
}

export async function decide({ system, data, questions }: DecisionRequest, { signal, timeoutMs = 3000, key = openaiKey() }:
  { signal?: AbortSignal; timeoutMs?: number; key?: string } = {}): Promise<{ answers: Map<string, Answer>; spend: Spend; ms: number }> {
  if (!key) throw new Error("Es ist kein OpenAI-Key hinterlegt.");
  if (!questions.length || questions.length > MAX_QUESTIONS) throw new Error(`Eine Anfrage braucht 1 bis ${MAX_QUESTIONS} Fragen.`);
  const start = Date.now();
  const timer = AbortSignal.timeout(timeoutMs);
  const response = await fetch("https://api.openai.com/v1/decisions", {
    method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timer]) : timer,
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    // „explicit“ ohne Markierung schaltet den Zwischenspeicher ab: Er greift erst ab 1.024 Tokens und das Schreiben kostet extra.
    body: JSON.stringify({ model: LUNA, prompt_cache_options: { mode: "explicit" }, questions,
      input: [{ role: "developer", content: system }, { role: "user", content: [{ type: "input_json", data }] }] }),
  });
  if (!response.ok) throw new Error(`OpenAI Decisions meldet HTTP ${response.status}`);
  const body = await response.json() as { answers?: unknown; usage?: unknown };
  const ms = Date.now() - start;
  return { answers: readAnswers(body.answers, questions), spend: decisionSpend(body.usage, ms), ms };
}

/** Prüft einen Key über die kostenlose Modellliste, ohne eine Anfrage an ein Modell zu stellen. */
export async function testOpenAI(key: string) {
  const res = await fetch("https://api.openai.com/v1/models", { redirect: "error", headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(15_000) })
    .catch(() => { throw new Error("Keine Verbindung zu OpenAI. Bitte Internet prüfen."); });
  if (res.status === 401) throw new Error("OpenAI lehnt den Key ab.");
  if (!res.ok) throw new Error(`OpenAI meldet HTTP ${res.status}.`);
  const list = await res.json() as { data?: { id: string }[] };
  if (!list.data?.some(m => m.id === LUNA)) throw new Error(`Der Key hat keinen Zugriff auf ${LUNA}.`);
}
