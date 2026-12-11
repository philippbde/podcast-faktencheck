import { createHash } from "node:crypto";

/**
 * Eckdaten einzelner Claude-Anfragen für das Aufrufprotokoll (lib/analytics.ts).
 * Gespeichert werden nur Größen, Einstellungen und Prüfsummen, nie Prompts oder Antworten.
 */
export interface RequestInfo {
  /** Angefragtes Modell (bei serverseitigem Ausweichen kann ein anderes geantwortet haben) */
  model?: string;
  effort?: string;
  maxTokens?: number;
  maxTurns?: number;
  tools?: string[];
  systemChars?: number;
  promptChars?: number;
  /** Quellenauszüge aus dem lokalen Cache und daraus tatsächlich zitierte URLs */
  sourceCacheOffered?: number;
  sourceCacheHits?: number;
  /** Größter Eingabekontext einer gemeldeten CLI-Hauptrunde (inklusive Prompt-Cache). */
  observedMaxPromptTokens?: number;
  /** Kurze Prüfsumme des Systemtexts (erkennt geänderte Prompts) */
  systemHash?: string;
  /** Dauer der Anfrage(n) in ms */
  durationMs?: number;
  /** Reine API-Zeit, wie sie das CLI meldet */
  durationApiMs?: number;
  /** Von der CLI gemeldete Runden */
  turns?: number;
  /** Von der CLI gemeldete Kosten (`total_cost_usd`) für den ganzen Lauf */
  totalCostUsd?: number;
}

export function shortHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

const textOf = (x: unknown): string =>
  typeof x === "string" ? x
    : Array.isArray(x) ? x.map(textOf).join("\n")
      : x && typeof x === "object" ? ("text" in x && typeof (x as { text: unknown }).text === "string" ? (x as { text: string }).text : "content" in x ? textOf((x as { content: unknown }).content) : "")
        : "";

/** Liest Modell, Aufwand und Größen aus dem JSON-Körper einer Messages-Anfrage. */
export function requestInfoOf(body: unknown): RequestInfo | null {
  if (typeof body !== "string" || body.length > 20_000_000) return null;
  try {
    const j = JSON.parse(body) as Record<string, unknown>;
    const system = textOf(j.system);
    const messages = Array.isArray(j.messages) ? j.messages : [];
    const tools = Array.isArray(j.tools) ? (j.tools as { name?: string; type?: string }[]).map((t) => t.name ?? t.type ?? "?") : [];
    return {
      model: typeof j.model === "string" ? j.model : undefined,
      effort: (j.output_config as { effort?: string } | undefined)?.effort,
      maxTokens: typeof j.max_tokens === "number" ? j.max_tokens : undefined,
      tools,
      systemChars: system.length,
      promptChars: messages.reduce((n: number, m) => n + textOf((m as { content?: unknown }).content).length, 0),
      systemHash: system ? shortHash(system) : undefined,
    };
  } catch {
    return null;
  }
}

interface Usage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** Schlüssel, über den eine Antwort ihrem gelesenen Verbrauch zugeordnet wird. */
export function usageKey(u: Usage): string {
  return [u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0].join(":");
}

const g = globalThis as unknown as { __requestInfos?: Map<string, RequestInfo & { at: number }> };
const pending = (g.__requestInfos ??= new Map());

/** Von recordingFetch aufgerufen, sobald die Antwort samt Verbrauch vorliegt. */
export function rememberRequest(u: Usage, info: RequestInfo) {
  const now = Date.now();
  for (const [k, v] of pending) if (now - v.at > 10 * 60_000) pending.delete(k);
  if (pending.size > 500) pending.clear();
  pending.set(usageKey(u), { ...info, at: now });
}

/** Von spendOf aufgerufen: holt (einmalig) die Eckdaten der Anfrage mit genau diesem Verbrauch. */
export function takeRequest(u: Usage): RequestInfo | undefined {
  const key = usageKey(u);
  const info = pending.get(key);
  if (!info) return undefined;
  pending.delete(key);
  const { at: _at, ...rest } = info;
  return rest;
}
