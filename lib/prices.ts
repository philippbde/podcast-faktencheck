import { OPUS } from "./models";

/**
 * Zentrale Preistabelle (Listenpreise der Anthropic-API, $ pro 1 Mio. Tokens).
 * Gilt für API- und Abo-Aufrufe gleich: Beim Abo ist der Listenpreis der Gegenwert, nicht der bezahlte Betrag.
 */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  /** Cache-Schreiben (5 Minuten) kostet das 1,25-Fache des Input-Preises. */
  cacheWrite: number;
}

const p = (input: number, output: number, cacheRead: number): ModelPrice => ({ input, output, cacheRead, cacheWrite: input * 1.25 });

export const PRICES: Record<string, ModelPrice> = {
  // Chat Completions. Über die Decisions API ist die Ausgabe kostenlos (lib/openai-decisions.ts).
  "gpt-6-luna": p(0.1, 0.5, 0.01),
  "gpt-4.1-mini": p(0.4, 1.6, 0.1),
  "gemini-3.1-flash-lite": p(0.25, 1.5, 0.025),
  "claude-haiku-5-5": p(0.1, 0.5, 0.01),
  "claude-sonnet-5-6": p(2, 10, 0.1),
  "claude-sonnet-5-5": p(2, 10, 0.1),
  "claude-sonnet-5": p(2, 10, 0.2),
  "claude-opus-5-6": p(4, 20, 0.2),
  "claude-opus-5-5": p(4, 20, 0.2),
  "claude-opus-5": p(5, 25, 0.5),
  "claude-opus-4-8": p(5, 25, 0.5),
};

/** Unbekannte Modelle rechnen wie bisher mit dem Preis von Opus. */
export const FALLBACK_PRICE_MODEL: string = OPUS;

/** Websuche: 10 $ je 1000 Suchen. Abrufe (web_fetch) kosten nur die gelesenen Tokens. */
export const SEARCH_USD = 0.01;
export const FETCH_USD = 0;

export interface TokenSplit {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Modellname ohne Zusätze wie „ (Abo)“ oder „[1m]“. */
export function baseModel(model: string): string {
  return model.replace(/ \(Abo\)$/, "").replace(/\[[^\]]*\]$/, "").trim();
}

export function priceOf(model: string): ModelPrice {
  return PRICES[baseModel(model)] ?? PRICES[FALLBACK_PRICE_MODEL];
}

export function hasKnownPrice(model: string): boolean {
  return baseModel(model) in PRICES;
}

/** Listenpreis der Tokens eines Aufrufs in USD. */
export function tokenCost(model: string, t: TokenSplit): number {
  const pr = priceOf(model);
  return (t.input * pr.input + t.cacheWrite * pr.cacheWrite + t.output * pr.output + t.cacheRead * pr.cacheRead) / 1e6;
}

/** Listenpreis samt Websuchen und Abrufen. */
export function listCost(model: string, t: TokenSplit, searches = 0, fetches = 0): number {
  return tokenCost(model, t) + searches * SEARCH_USD + fetches * FETCH_USD;
}
