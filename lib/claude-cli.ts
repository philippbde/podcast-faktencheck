import { beginSubscriptionCall, observeSubscriptionLimits, pauseSubscription, subscriptionPause } from "./subscription-activity";
import { limitFrom, pauseText, RESUME_GRACE } from "./subscription-limit";
import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Spend } from "./claude";
import { shortHash, type RequestInfo } from "./calltrace";

/**
 * Claude über das Abo: ruft die lokal angemeldete Claude-Code-CLI (`claude -p`) auf.
 * Abgerechnet wird über das claude.ai-Abo (Limits statt Guthaben), nicht über den API-Key.
 */

function claudeBin() {
  const local = path.join(os.homedir(), ".local", "bin", "claude");
  return fs.existsSync(local) ? local : "claude";
}

/** Umgebung ohne API-Keys – sonst würde die CLI stillschweigend über die API abrechnen. */
function cliEnv(): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k === "OPENAI_API_KEY" || k === "GEMINI_API_KEY" || k.startsWith("ANTHROPIC_") || k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE") continue;
    env[k] = v;
  }
  return env as NodeJS.ProcessEnv;
}

/** Leerer Arbeitsordner, damit keine CLAUDE.md oder Projekteinstellungen mitgeladen werden. */
function workDir() {
  const dir = path.join(os.tmpdir(), "faktencheck-claude-cli");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export class CliError extends Error {
  cost: Spend[];
  constructor(msg: string, cost: Spend[] = []) {
    super(msg);
    this.cost = cost;
  }
}

/** Das Abo ist am Limit. `limitUntil` nennt den Zeitpunkt, ab dem neue Versuche sinnvoll sind. */
export class LimitError extends CliError {
  limitUntil: number;
  constructor(until: number, cost: Spend[] = []) {
    super(pauseText(until), cost);
    this.limitUntil = until + RESUME_GRACE;
  }
}

export interface CliRun {
  text: string;
  structured: unknown;
  /** Namen erfolgreich zurückgekehrter Werkzeuge (z. B. WebSearch, WebFetch) */
  toolUses: string[];
  sourceUrls: string[];
  sourceTexts: Map<string, string>;
  cost: Spend[];
}

interface ModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  webSearchRequests?: number;
  costUSD?: number;
}

export interface CliResultEvent {
  modelUsage?: Record<string, ModelUsage>;
  total_cost_usd?: number;
  duration_ms?: number;
  duration_api_ms?: number;
  num_turns?: number;
}

/**
 * Verbrauch je Modell; Dollar bleiben 0, weil das Abo zahlt.
 * Die CLI meldet neben dem angefragten Modell auch interne Hilfsmodelle (z. B. Haiku, das für WebFetch
 * Seiten zusammenfasst). Sie werden als Hilfsmodell desselben Aufrufs markiert, nicht als eigene Prüfung.
 */
export function spendsOf(r: CliResultEvent | null | undefined, run: RequestInfo & { runId?: string; fetches?: number } = {}): Spend[] {
  const entries = Object.entries(r?.modelUsage ?? {});
  const requested = run.model ?? "";
  const byOutput = [...entries].sort((a, b) => (b[1].outputTokens ?? 0) - (a[1].outputTokens ?? 0));
  const main = entries.find(([m]) => requested && (m === requested || m.startsWith(requested)))?.[0] ?? byOutput[0]?.[0];
  const request = { ...run, durationMs: r?.duration_ms ?? run.durationMs, durationApiMs: r?.duration_api_ms, turns: r?.num_turns, totalCostUsd: r?.total_cost_usd };
  delete (request as { fetches?: number }).fetches;
  return entries.map(([model, u]) => ({
    model: `${model} (Abo)`,
    tokens: (u.inputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0),
    tokensUsd: 0,
    searches: u.webSearchRequests ?? 0,
    searchUsd: 0,
    via: "Abo" as const,
    input: u.inputTokens ?? 0,
    output: u.outputTokens ?? 0,
    cacheRead: u.cacheReadInputTokens ?? 0,
    cacheWrite: u.cacheCreationInputTokens ?? 0,
    fetches: model === main ? run.fetches ?? 0 : 0,
    turns: model === main ? r?.num_turns ?? 0 : 0,
    helper: model !== main,
    cliCostUsd: u.costUSD,
    request,
  }));
}

/** WebSearch liefert Treffer je nach CLI-Version als Objekte, JSON-Text oder Markdown-Links. */
function collectSearchUrls(value: unknown, urls: Set<string>) {
  if (typeof value === "string") {
    for (const match of value.matchAll(/https?:\/\/[^\s<>"'\]\\]+/gi)) {
      let url = match[0];
      if (url.endsWith(")") && url.split(")").length > url.split("(").length) url = url.slice(0, -1);
      urls.add(url);
    }
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectSearchUrls(item, urls);
  }
}

/** Nur strukturierte Suchtreffer verknüpfen einen Belegtext eindeutig mit einer URL. */
function collectSearchTexts(value: unknown, texts: Map<string, string>) {
  if (typeof value === "string" && /^[\s]*[\[{]/.test(value)) {
    try { collectSearchTexts(JSON.parse(value), texts); } catch {}
  } else if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    const excerpt = row.snippet ?? row.description;
    if (typeof row.url === "string" && typeof excerpt === "string") {
      if (!texts.has(row.url)) texts.set(row.url, excerpt.slice(0, 12_000));
    } else {
      for (const item of Object.values(row)) collectSearchTexts(item, texts);
    }
  }
}

function toolText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map(block => block?.type === "text" && typeof block.text === "string" ? block.text : "").join("\n");
}

export function runClaudeCli(opts: {
  stage?: string;
  prompt: string;
  system: string;
  model: string;
  tools: string[];
  schema?: object;
  maxTurns: number;
  effort?: "low" | "medium" | "high";
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<CliRun> {
  // Während der Pause gar nicht erst anfragen; ein eingetragenes Ersatzmodell übernimmt dadurch sofort.
  const paused = subscriptionPause(opts.model);
  if (paused) return Promise.reject(new LimitError(paused.until));
  const args = [
    "-p",
    "--model", opts.model,
    "--system-prompt", opts.system,
    "--tools", opts.tools.join(","),
    "--allowedTools", opts.tools.join(","),
    "--output-format", "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--setting-sources", "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--max-turns", String(opts.maxTurns),
    "--effort", opts.effort ?? "medium",
  ];
  if (opts.schema) args.push("--json-schema", JSON.stringify(opts.schema));

  return new Promise((resolve, reject) => {
    opts.signal?.throwIfAborted();
    const child = spawn(claudeBin(), args, { cwd: workDir(), env: cliEnv(), stdio: ["pipe", "pipe", "pipe"] });
    const endSubscriptionCall = beginSubscriptionCall(opts.stage ?? "Claude");
    let buf = "";
    let stderr = "";
    const toolUses: string[] = [];
    const pendingTools = new Map<string, { name: string; url?: string }>();
    const sourceUrls = new Set<string>();
    const sourceTexts = new Map<string, string>();
    let result: Record<string, unknown> | null = null;
    let failure: string | null = null;
    let limitInfo: unknown;
    let done = false;

    const finish = (err: Error | null, value?: CliRun) => {
      if (done) return;
      done = true;
      endSubscriptionCall();
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (!child.killed && child.exitCode === null) child.kill("SIGTERM");
      if (err) reject(err);
      else resolve(value!);
    };
    const onAbort = () => finish(opts.signal!.reason instanceof Error ? opts.signal!.reason : new Error("Abgebrochen"));
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const limit = opts.timeoutMs ?? 5 * 60_000;
    const timer = setTimeout(() => finish(new CliError(`Claude-Abo: keine Antwort nach ${Math.round(limit / 60_000)} Minuten.`)), limit);

    const startedAt = Date.now();
    let fetches = 0;
    let observedMaxPromptTokens: number | undefined;
    const runInfo = (): RequestInfo & { runId: string; fetches: number } => ({
      runId: `cli_${startedAt.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      model: opts.model, effort: opts.effort ?? "medium", maxTurns: opts.maxTurns, tools: opts.tools,
      systemChars: opts.system.length, promptChars: opts.prompt.length, systemHash: shortHash(opts.system),
      durationMs: Date.now() - startedAt, fetches, observedMaxPromptTokens,
    });

    const handle = (line: string) => {
      if (!line.trim()) return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === "system" && ev.subtype === "init" && ev.apiKeySource && ev.apiKeySource !== "none") {
        // Würde über einen API-Key laufen statt über das Abo – sofort abbrechen.
        failure = "Claude Code ist nicht mit dem Abo angemeldet, sondern nutzt einen API-Key.";
        child.kill("SIGTERM");
      }
      if (!failure && ev.type === "rate_limit_event") {
        limitInfo = ev.rate_limit_info;
        observeSubscriptionLimits(limitInfo);
      }
      if (ev.type === "assistant") {
        const message = ev.message as {
          content?: { type: string; id: string; name?: string; input?: { url?: string } }[];
          usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
        } | undefined;
        const usage = message?.usage;
        if (!ev.parent_tool_use_id && typeof usage?.input_tokens === "number") {
          const promptTokens = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
          if (promptTokens > 0) observedMaxPromptTokens = Math.max(observedMaxPromptTokens ?? 0, promptTokens);
        }
        const content = message?.content ?? [];
        for (const b of content) if (b.type === "tool_use" && b.name) {
          pendingTools.set(b.id, { name: b.name, url: b.input?.url });
          if (b.name === "WebFetch") fetches++;
        }
      }
      if (ev.type === "user") {
        const content = (ev.message as { content?: { type: string; tool_use_id: string; is_error?: boolean; content?: unknown }[] })?.content;
        if (Array.isArray(content)) for (const b of content) {
          const tool = pendingTools.get(b.tool_use_id);
          if (b.type !== "tool_result" || !tool) continue;
          if (!b.is_error) {
            const meta = content.filter(block => block.type === "tool_result").length === 1 ? ev.tool_use_result : undefined;
            toolUses.push(tool.name);
            if (tool.name === "WebFetch") {
              if (tool.url) sourceUrls.add(tool.url);
              // tool_use_result ist Metadatum des ganzen Events. Nur einem einzelnen
              // Ergebnis zuordnen, damit parallele Abrufe keine Belegtexte vertauschen.
              const fetch = meta as { url?: string; result?: string } | undefined;
              const finalUrl = fetch?.url;
              if (finalUrl) sourceUrls.add(finalUrl);
              const excerpt = (toolText(b.content) || toolText(fetch?.result)).slice(0, 12_000);
              if (excerpt) for (const url of new Set([tool.url, finalUrl])) {
                if (url) sourceTexts.set(url, excerpt);
              }
            }
            if (tool.name === "WebSearch") {
              collectSearchUrls(meta, sourceUrls);
              collectSearchUrls(b.content, sourceUrls);
              collectSearchTexts(meta, sourceTexts);
              collectSearchTexts(b.content, sourceTexts);
            }
          }
          pendingTools.delete(b.tool_use_id);
        }
      }
      if (ev.type === "result") result = ev;
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        handle(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    });
    child.stderr.on("data", (d: Buffer) => (stderr = (stderr + d.toString("utf8")).slice(-4000)));
    child.on("error", (e) => finish(new CliError(`Claude Code lässt sich nicht starten (${e.message}).`)));
    child.on("close", (code) => {
      handle(buf);
      const r = result as (Record<string, unknown> & CliResultEvent) | null;
      const cost = spendsOf(r, runInfo());
      if (failure) return finish(new CliError(failure, cost));
      if (!r) return finish(new CliError(`Claude Code hat nichts geliefert (Exit ${code}). ${stderr.trim().slice(-300)}`, cost));
      if (r.is_error || r.subtype !== "success") {
        const msg = typeof r.result === "string" && r.result ? r.result : String(r.subtype ?? "Fehler");
        const reached = limitFrom(msg, limitInfo);
        if (reached) {
          try { pauseSubscription(reached); } catch (error) { console.warn("Claude-Abo: Pause konnte nicht gespeichert werden.", error); }
          return finish(new LimitError(reached.until, cost));
        }
        return finish(new CliError(`Claude-Abo: ${msg.slice(0, 300)}`, cost));
      }
      finish(null, { text: typeof r.result === "string" ? r.result : "", structured: r.structured_output, toolUses, sourceUrls: [...sourceUrls], sourceTexts, cost });
    });

    child.stdin.on("error", (e) => finish(new CliError(`Claude Code konnte die Anfrage nicht lesen (${e.message}).`)));
    child.stdin.end(opts.prompt);
  });
}

/** Für die Einstellungen: Ist Claude Code installiert und mit einem Abo angemeldet? */
export function cliAuthStatus(): Promise<{ ok: boolean; plan?: string; error?: string; expiresAt?: number }> {
  return new Promise((resolve) => {
    execFile(claudeBin(), ["auth", "status"], { env: cliEnv(), cwd: workDir(), timeout: 20_000 }, (err, stdout) => {
      if (err && !stdout) return resolve({ ok: false, error: "Claude Code wurde auf diesem Mac nicht gefunden." });
      try {
        const s = JSON.parse(stdout) as { loggedIn?: boolean; authMethod?: string; subscriptionType?: string; loginExpiresAt?: string | number };
        if (!s.loggedIn) return resolve({ ok: false, error: "Claude Code ist nicht angemeldet." });
        if (s.authMethod !== "claude.ai") return resolve({ ok: false, error: "Claude Code ist nicht mit einem claude.ai-Abo angemeldet." });
        const expiresAt = s.loginExpiresAt === undefined ? NaN : new Date(s.loginExpiresAt).getTime();
        resolve({ ok: true, plan: s.subscriptionType, ...(Number.isFinite(expiresAt) ? { expiresAt } : {}) });
      } catch {
        resolve({ ok: false, error: "Anmeldestatus von Claude Code nicht lesbar." });
      }
    });
  });
}

const WARN_BEFORE = 7 * 24 * 3600_000;
const g = globalThis as { __claudeLogin?: { at: number; status: ReturnType<typeof cliAuthStatus> } };

/** Warnung für die Seitenleiste, wenn die Anmeldung bald abläuft. Fragt die CLI höchstens stündlich und hält keine Seite auf. */
export async function loginWarning(now = Date.now()): Promise<string | undefined> {
  if (!g.__claudeLogin || now - g.__claudeLogin.at > 3600_000) g.__claudeLogin = { at: now, status: cliAuthStatus() };
  const status = await Promise.race([g.__claudeLogin.status, new Promise<null>(resolve => setTimeout(resolve, 1500, null).unref())]);
  if (!status?.expiresAt || status.expiresAt - now > WARN_BEFORE) return;
  const day = new Date(status.expiresAt).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
  return status.expiresAt <= now ? "Anmeldung abgelaufen" : `Anmeldung läuft am ${day} ab`;
}
