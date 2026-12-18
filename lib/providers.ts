import { z } from "zod";
import type { Spend } from "./claude";
import type { Model } from "./model-router";
import { tokenCost } from "./prices";

export async function structured<T extends z.ZodTypeAny>(model: Model, local: string | undefined, schema: T,
  system: string, prompt: string, maxTokens: number, signal?: AbortSignal): Promise<{ analysis: z.infer<T>; cost: Spend[] }> {
  const offline = model === "ollama";
  const google = model === "gemini-3.1-flash-lite";
  if (!offline && !google && model !== "gpt-4.1-mini") throw Error("Unbekannter Anbieter.");
  const name = offline ? local : model;
  const service = offline ? "Ollama" : google ? "Google" : "OpenAI";
  const key = offline ? null : google ? process.env.GEMINI_API_KEY : process.env.OPENAI_API_KEY;
  if (!name || (!offline && !key)) throw Error(service + " ist nicht eingerichtet.");
  const base = offline ? "http://127.0.0.1:11434/v1" : google ? "https://generativelanguage.googleapis.com/v1beta/openai" : "https://api.openai.com/v1";
  const timer = AbortSignal.timeout(300000);
  const response = await fetch(base + "/chat/completions", {
    method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timer]) : timer,
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}) },
    body: JSON.stringify({ model: name, max_tokens: maxTokens, response_format: { type: "json_object" },
      messages: [{ role: "system", content: system + "\nAntworte nur als JSON gemäß diesem Schema: " + JSON.stringify(z.toJSONSchema(schema)) },
        { role: "user", content: prompt }] }),
  });
  if (!response.ok) throw Error(service + " meldet HTTP " + response.status);
  const data = await response.json();
  const input = data.usage?.prompt_tokens ?? 0;
  const output = Math.max(data.usage?.completion_tokens ?? 0, (data.usage?.total_tokens ?? 0) - input);
  const tokensUsd = offline ? 0 : tokenCost(model, { input, output, cacheWrite: 0, cacheRead: 0 });
  const cost: Spend[] = [{ service, model: data.model || name, via: offline ? "Lokal" : "API",
    input, output, tokens: input + output, tokensUsd, searches: 0, searchUsd: 0 }];
  try {
    const choice = data.choices[0];
    if (choice.finish_reason !== "stop") throw Error();
    return { analysis: schema.parse(JSON.parse(choice.message.content)), cost };
  } catch {
    throw Object.assign(Error(service + " lieferte keine vollständige strukturierte Antwort."), { cost });
  }
}
