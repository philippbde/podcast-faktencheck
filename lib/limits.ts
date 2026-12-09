import Anthropic from "@anthropic-ai/sdk";
import { getSettings } from "./settings";

/** Ein Rate-Limit aus den `anthropic-ratelimit-*`-Headern: Obergrenze pro Minute, Rest, Zeitpunkt des Auffüllens. */
export interface Bucket {
  limit: number;
  remaining: number;
  reset: string | null;
}

export interface ModelLimits {
  model: string;
  at: number;
  requests?: Bucket;
  inputTokens?: Bucket;
  outputTokens?: Bucket;
}

export interface LimitsReport {
  anthropic: {
    models: ModelLimits[];
    /** Zeitpunkt der letzten Ablehnung wegen leerem Guthaben, falls seitdem keine Anfrage durchging. */
    creditEmptyAt: number | null;
    /** Zeitpunkt der letzten 429-Antwort. */
    rateLimitedAt: number | null;
  };
  deepgram: { balances: { amount: number; units: string }[] } | { error: string } | null;
}

interface State {
  models: Map<string, ModelLimits>;
  creditEmptyAt: number | null;
  rateLimitedAt: number | null;
  deepgram: { at: number; value: LimitsReport["deepgram"] } | null;
}

const g = globalThis as unknown as { __limits?: State };
const state: State = (g.__limits ??= { models: new Map(), creditEmptyAt: null, rateLimitedAt: null, deepgram: null });

function bucket(h: Headers, name: string): Bucket | undefined {
  const limit = h.get(`anthropic-ratelimit-${name}-limit`);
  const remaining = h.get(`anthropic-ratelimit-${name}-remaining`);
  if (limit == null || remaining == null) return undefined;
  return { limit: Number(limit), remaining: Number(remaining), reset: h.get(`anthropic-ratelimit-${name}-reset`) };
}

function modelOf(body: unknown): string | null {
  if (typeof body !== "string") return null;
  const m = /"model"\s*:\s*"([^"]+)"/.exec(body);
  return m ? m[1] : null;
}

/**
 * fetch für den Anthropic-Client: liest bei jeder Messages-Antwort die Limits mit.
 * So entstehen keine zusätzlichen Anfragen.
 */
export const recordingFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  try {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/v1\/messages(\?|$)/.test(url)) {
      const model = modelOf(init?.body);
      const h = res.headers;
      const requests = bucket(h, "requests");
      const inputTokens = bucket(h, "input-tokens");
      const outputTokens = bucket(h, "output-tokens");
      if (model && (requests || inputTokens || outputTokens)) {
        state.models.set(model, { model, at: Date.now(), requests, inputTokens, outputTokens });
      }
      if (res.ok) state.creditEmptyAt = null;
      else if (res.status === 429) state.rateLimitedAt = Date.now();
      else if (res.status === 400) {
        const text = await res.clone().text().catch(() => "");
        if (/credit balance/i.test(text)) state.creditEmptyAt = Date.now();
      }
    }
  } catch {
    // Mitlesen darf eine Anfrage nie scheitern lassen.
  }
  return res;
};

/** Winzige Anfrage (1 Token Ausgabe), damit Limits auch vor dem ersten Check sichtbar sind. Kostet Bruchteile eines Cents. */
async function probe(model: string) {
  const key = getSettings().anthropicKey;
  if (!key) return;
  const c = new Anthropic({ apiKey: key, maxRetries: 0, timeout: 20_000, fetch: recordingFetch });
  await c.messages.create({ model, max_tokens: 1, output_config: { effort: "low" }, messages: [{ role: "user", content: "." }] }).catch(() => {});
}

async function deepgramBalances(): Promise<LimitsReport["deepgram"]> {
  const k = getSettings().deepgramKey;
  if (!k) return null;
  if (state.deepgram && Date.now() - state.deepgram.at < 60_000) return state.deepgram.value;
  let value: LimitsReport["deepgram"];
  try {
    const headers = { Authorization: `Token ${k}` };
    const pr = await fetch("https://api.deepgram.com/v1/projects", { headers });
    if (!pr.ok) throw new Error(`Projekte nicht lesbar (${pr.status})`);
    const projects = ((await pr.json()) as { projects?: { project_id: string }[] }).projects ?? [];
    const balances: { amount: number; units: string }[] = [];
    for (const p of projects) {
      const br = await fetch(`https://api.deepgram.com/v1/projects/${p.project_id}/balances`, { headers });
      if (!br.ok) throw new Error(br.status === 403 ? "Dieser Key darf das Guthaben nicht lesen. Dafür braucht es einen Deepgram-Key mit der Rolle Admin oder Owner" : `Guthaben nicht lesbar (${br.status})`);
      const j = (await br.json()) as { balances?: { amount: number; units: string }[] };
      for (const b of j.balances ?? []) balances.push({ amount: Number(b.amount), units: b.units });
    }
    value = { balances };
  } catch (e) {
    value = { error: e instanceof Error ? e.message : String(e) };
  }
  state.deepgram = { at: Date.now(), value };
  return value;
}

export async function limitsReport(models: string[]): Promise<LimitsReport> {
  const stale = models.filter((m) => {
    const l = state.models.get(m);
    return !l || Date.now() - l.at > 10 * 60_000;
  });
  const [, deepgram] = await Promise.all([Promise.all(stale.map(probe)), deepgramBalances()]);
  return {
    anthropic: {
      models: models.map((m) => state.models.get(m)).filter((x): x is ModelLimits => !!x),
      creditEmptyAt: state.creditEmptyAt,
      rateLimitedAt: state.rateLimitedAt,
    },
    deepgram,
  };
}
