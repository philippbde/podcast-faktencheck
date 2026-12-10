import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Spend } from "./claude";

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
    if (k.startsWith("ANTHROPIC_") || k.startsWith("CLAUDE_CODE_") || k === "CLAUDECODE") continue;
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

export interface CliRun {
  text: string;
  structured: unknown;
  /** Namen erfolgreich zurückgekehrter Werkzeuge (z. B. WebSearch, WebFetch) */
  toolUses: string[];
  sourceUrls: string[];
  cost: Spend[];
}

interface ModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  webSearchRequests?: number;
}

/** Verbrauch je Modell; Dollar bleiben 0, weil das Abo zahlt. */
function spendsOf(modelUsage: Record<string, ModelUsage> | undefined): Spend[] {
  return Object.entries(modelUsage ?? {}).map(([model, u]) => ({
    model: `${model} (Abo)`,
    tokens: (u.inputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0),
    tokensUsd: 0,
    searches: u.webSearchRequests ?? 0,
    searchUsd: 0,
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

export function runClaudeCli(opts: {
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
    let buf = "";
    let stderr = "";
    const toolUses: string[] = [];
    const pendingTools = new Map<string, { name: string; url?: string }>();
    const sourceUrls = new Set<string>();
    let result: Record<string, unknown> | null = null;
    let failure: string | null = null;
    let done = false;

    const finish = (err: Error | null, value?: CliRun) => {
      if (done) return;
      done = true;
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
      if (ev.type === "assistant") {
        const content = (ev.message as { content?: { type: string; id: string; name?: string; input?: { url?: string } }[] })?.content ?? [];
        for (const b of content) if (b.type === "tool_use" && b.name) pendingTools.set(b.id, { name: b.name, url: b.input?.url });
      }
      if (ev.type === "user") {
        const content = (ev.message as { content?: { type: string; tool_use_id: string; is_error?: boolean; content?: unknown }[] })?.content;
        if (Array.isArray(content)) for (const b of content) {
          const tool = pendingTools.get(b.tool_use_id);
          if (b.type !== "tool_result" || !tool) continue;
          if (!b.is_error) {
            toolUses.push(tool.name);
            if (tool.name === "WebFetch") {
              if (tool.url) sourceUrls.add(tool.url);
              const finalUrl = (ev.tool_use_result as { url?: string } | undefined)?.url;
              if (finalUrl) sourceUrls.add(finalUrl);
            }
            if (tool.name === "WebSearch") {
              collectSearchUrls(ev.tool_use_result, sourceUrls);
              collectSearchUrls(b.content, sourceUrls);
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
      const r = result as (Record<string, unknown> & { modelUsage?: Record<string, ModelUsage> }) | null;
      const cost = spendsOf(r?.modelUsage);
      if (failure) return finish(new CliError(failure, cost));
      if (!r) return finish(new CliError(`Claude Code hat nichts geliefert (Exit ${code}). ${stderr.trim().slice(-300)}`, cost));
      if (r.is_error || r.subtype !== "success") {
        const msg = typeof r.result === "string" && r.result ? r.result : String(r.subtype ?? "Fehler");
        return finish(new CliError(`Claude-Abo: ${msg.slice(0, 300)}`, cost));
      }
      finish(null, { text: typeof r.result === "string" ? r.result : "", structured: r.structured_output, toolUses, sourceUrls: [...sourceUrls], cost });
    });

    child.stdin.end(opts.prompt);
  });
}

/** Für die Einstellungen: Ist Claude Code installiert und mit einem Abo angemeldet? */
export function cliAuthStatus(): Promise<{ ok: boolean; plan?: string; error?: string }> {
  return new Promise((resolve) => {
    execFile(claudeBin(), ["auth", "status"], { env: cliEnv(), cwd: workDir(), timeout: 20_000 }, (err, stdout) => {
      if (err && !stdout) return resolve({ ok: false, error: "Claude Code wurde auf diesem Mac nicht gefunden." });
      try {
        const s = JSON.parse(stdout) as { loggedIn?: boolean; authMethod?: string; subscriptionType?: string };
        if (!s.loggedIn) return resolve({ ok: false, error: "Claude Code ist nicht angemeldet." });
        if (s.authMethod !== "claude.ai") return resolve({ ok: false, error: "Claude Code ist nicht mit einem claude.ai-Abo angemeldet." });
        resolve({ ok: true, plan: s.subscriptionType });
      } catch {
        resolve({ ok: false, error: "Anmeldestatus von Claude Code nicht lesbar." });
      }
    });
  });
}
