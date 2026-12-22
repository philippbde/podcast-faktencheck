import { z } from "zod";
import type { Spend } from "./claude";
import type { Model } from "./model-router";
import { GEMINI, LUNA } from "./models";
import { tokenCost } from "./prices";
import { openaiKey } from "./settings";

export async function structured<T extends z.ZodTypeAny>(model: Model, local: string | undefined, schema: T,
  system: string, prompt: string, maxTokens: number, signal?: AbortSignal): Promise<{ analysis: z.infer<T>; cost: Spend[] }> {
  const offline = model === "ollama";
  const google = model === GEMINI;
  if (!offline && !google && model !== LUNA) throw Error("Unbekannter Anbieter.");
  const name = offline ? local : model;
  const service = offline ? "Ollama" : google ? "Google" : "OpenAI";
  const key = offline ? null : google ? process.env.GEMINI_API_KEY : openaiKey();
  if (!name || (!offline && !key)) throw Error(service + " ist nicht eingerichtet.");
  const base = offline ? "http://127.0.0.1:11434/v1" : google ? "https://generativelanguage.googleapis.com/v1beta/openai" : "https://api.openai.com/v1";
  const { $schema: _drop, ...json } = z.toJSONSchema(schema) as Record<string, unknown>;
  // Luna hält ein festes Schema ein, die übrigen Anbieter bekommen es als Text.
  const strict = model === LUNA;
  const format = strict
    ? { max_completion_tokens: maxTokens, reasoning_effort: "low", response_format: { type: "json_schema", json_schema: { name: "antwort", strict: true, schema: json } } }
    : { max_tokens: maxTokens, response_format: { type: "json_object" } };
  const timer = AbortSignal.timeout(300000);
  const response = await fetch(base + "/chat/completions", {
    method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timer]) : timer,
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}) },
    body: JSON.stringify({ model: name, ...format,
      messages: [{ role: "system", content: strict ? system : system + "\nAntworte nur als JSON gemäß diesem Schema: " + JSON.stringify(json) },
        { role: "user", content: prompt }] }),
  });
  if (!response.ok) throw Error(service + " meldet HTTP " + response.status);
  const data = await response.json();
  const input = data.usage?.prompt_tokens ?? 0;
  const output = Math.max(data.usage?.completion_tokens ?? 0, (data.usage?.total_tokens ?? 0) - input);
  const cacheRead = Math.min(input, data.usage?.prompt_tokens_details?.cached_tokens ?? 0);
  const tokensUsd = offline ? 0 : tokenCost(model, { input: input - cacheRead, output, cacheWrite: 0, cacheRead });
  const cost: Spend[] = [{ service, model: data.model || name, via: offline ? "Lokal" : "API",
    input: input - cacheRead, cacheRead, output, tokens: input + output, tokensUsd, searches: 0, searchUsd: 0 }];
  try {
    const choice = data.choices[0];
    if (choice.finish_reason !== "stop") throw Error();
    return { analysis: schema.parse(JSON.parse(choice.message.content)), cost };
  } catch {
    throw Object.assign(Error(service + " lieferte keine vollständige strukturierte Antwort."), { cost });
  }
}
