import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CliError, type CliRun } from "./claude-cli";
import type { Spend } from "./claude";

/**
 * Kostenlose Modelle über die lokal installierte OpenCode-CLI (`opencode run`).
 * Die Modelle mit Preis 0 laufen ohne Abo und ohne API-Key; abgerechnet wird
 * nichts (Dollar bleiben 0, Tokens werden trotzdem gezählt).
 *
 * Sicherheit: Die App füttert das Modell mit fremden Podcast-Transkripten.
 * Deshalb läuft jeder Lauf in einem leeren Arbeitsordner mit einer erzeugten
 * Konfiguration, die genau einen Agenten erlaubt:
 * - "redaktion": keine Werkzeuge (Gliederung, Übersicht, Einordnung …)
 * - "faktencheck": nur webfetch (Rechercheaufträge)
 * Shell, Dateien, execute und alles Übrige sind per Konfiguration verboten.
 */

/** Kostenlose OpenCode-Modelle (Stand: `opencode models`, Preis durchgehend 0). */
export const FREE_OPENCODE_MODELS: { id: string; label: string }[] = [
  { id: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek V4.1 Flash (Free)" },
  { id: "opencode/big-pickle", label: "Big Pickle (Free)" },
  { id: "opencode/muse-ember-1.1-free", label: "Muse Ember 1.1 (Free)" },
  { id: "opencode/flint-v1.1-free", label: "Flint 1.1 (Free)" },
  { id: "opencode/hy4-flash-free", label: "Hy4 Flash (Free)" },
  { id: "opencode/iceman-free", label: "Iceman (Free)" },
  { id: "opencode/mimo-v2.6-flash-free", label: "MiMo-V2.6-Flash (Free)" },
  { id: "opencode/nemotron-3.5-lightning-free", label: "Nemotron 3.5 Lightning (Free)" },
  { id: "opencode/nemotron-3.5-super-vl-free", label: "Nemotron 3.5 Super VL (Free)" },
  { id: "opencode/seaglass-alpha-free", label: "Seaglass Alpha (Free)" },
  { id: "opencode/subq-savant-1.4-free", label: "SubQ Savant 1.4 (Free)" },
  { id: "opencode/tidepool-alpha-free", label: "Tidepool Alpha (Free)" },
];

export const DEFAULT_FREE_MODEL = "opencode/deepseek-v4.1-flash-free";

export function isFreeOpenCodeModel(id: unknown): id is string {
  return typeof id === "string" && FREE_OPENCODE_MODELS.some((m) => m.id === id);
}

function openCodeBin() {
  const local = path.join(os.homedir(), ".opencode", "bin", "opencode");
  return fs.existsSync(local) ? local : "opencode";
}

/** Leerer Arbeitsordner mit der festen Agenten-Konfiguration (siehe oben). Getrennte Ordner je Agent, damit parallele Läufe ihre Konfiguration nicht überschreiben. */
function workDir(web: boolean) {
  const dir = path.join(os.tmpdir(), "faktencheck-opencode-cli", web ? "faktencheck" : "redaktion");
  fs.mkdirSync(dir, { recursive: true });
  const denied = {
    bash: false, edit: false, write: false, read: false, grep: false, glob: false,
    list: false, patch: false, task: false, execute: false, websearch: false,
    question: false, skill: false, browser: false,
  };
  const config = {
    $schema: "https://opencode.ai/config.json",
    agent: {
      [web ? "faktencheck" : "redaktion"]: {
        description: web ? "Nur Web-Abruf, keine lokalen Werkzeuge" : "Keine Werkzeuge, nur Text aus der Eingabe verarbeiten",
        mode: "primary",
        tools: { ...denied, webfetch: web },
      },
    },
  };
  fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify(config, null, 2), { mode: 0o600 });
  return dir;
}

/** Erste JSON-Struktur aus einer Modellantwort holen (Antworten kommen als Fließtext). */
export function extractJsonValue(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const start = Math.min(...[trimmed.indexOf("{"), trimmed.indexOf("[")].filter((i) => i >= 0), Infinity);
    const end = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
    if (!Number.isFinite(start) || end <= start) return undefined;
    try {
      return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    } catch {
      return undefined;
    }
  }
}

const SEARCH_HOST = /(^|\.)(bing\.com|duckduckgo\.com|search\.brave\.com|mojeek\.com|ecosia\.org|startpage\.com)$/i;

function collectUrls(value: unknown, urls: Set<string>) {
  if (typeof value === "string") {
    for (const match of value.matchAll(/https?:\/\/[^\s<>"'\]\\]+/gi)) {
      let url = match[0];
      if (url.endsWith(")") && url.split(")").length > url.split("(").length) url = url.slice(0, -1);
      urls.add(url);
    }
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectUrls(item, urls);
  }
}

interface StepTokens {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
}

export function runOpenCodeCli(opts: {
  prompt: string;
  system: string;
  model: string;
  /** Faktencheck/Recherche dürfen das Web abrufen; alles andere bleibt werkzeuglos. */
  web?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<CliRun> {
  if (!isFreeOpenCodeModel(opts.model)) {
    return Promise.reject(new CliError(`„${opts.model}" ist kein kostenloses OpenCode-Modell. Bitte in den Einstellungen ein Free-Modell wählen.`));
  }
  const agent = opts.web ? "faktencheck" : "redaktion";
  const args = [
    "run", "--standalone", "--archived",
    "--agent", agent,
    "--format", "json",
    "--model", opts.model,
    "--title", "faktencheck",
  ];
  // OpenCode kennt kein --system-prompt: Anweisungen stehen vor der Eingabe.
  const fullPrompt = opts.system ? `${opts.system}\n\n---\n\n${opts.prompt}` : opts.prompt;

  return new Promise((resolve, reject) => {
    opts.signal?.throwIfAborted();
    let child;
    try {
      child = spawn(openCodeBin(), args, { cwd: workDir(!!opts.web), env: process.env, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      return reject(new CliError(`OpenCode lässt sich nicht starten (${e instanceof Error ? e.message : String(e)}).`));
    }
    let buf = "";
    let stderr = "";
    let text = "";
    const toolUses: string[] = [];
    const sourceUrls = new Set<string>();
    let tokens = 0;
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
    const timer = setTimeout(() => finish(new CliError(`Kostenlos-Modell: keine Antwort nach ${Math.round(limit / 60_000)} Minuten.`, spends())), limit);

    const spends = (): Spend[] => tokens > 0 || failure
      ? [{ model: `${opts.model} (Free)`, tokens, tokensUsd: 0, searches: 0, searchUsd: 0 }]
      : [];

    const handle = (line: string) => {
      if (!line.trim()) return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      const part = (ev.part ?? {}) as Record<string, unknown>;
      if (ev.type === "text" && typeof part.text === "string") {
        text += part.text;
      }
      if (ev.type === "tool_use") {
        const state = (part.state ?? {}) as { status?: string; input?: { url?: string }; output?: unknown };
        if (part.tool === "webfetch" && state.status === "completed") {
          toolUses.push("webfetch");
          const url = state.input?.url;
          if (url) sourceUrls.add(url);
          // Suchergebnisseiten (z. B. Bing) liefern die Treffer-URLs im Text mit.
          if (url) {
            try {
              const host = new URL(url).hostname;
              if (SEARCH_HOST.test(host)) collectUrls(state.output, sourceUrls);
            } catch { /* keine URL – nichts zu sammeln */ }
          }
        }
      }
      if (ev.type === "step_finish") {
        const t = (part.tokens ?? {}) as StepTokens;
        tokens += (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0);
      }
      if (ev.type === "error") {
        const err = (ev.error ?? {}) as { type?: string; message?: string; retryAfterMs?: number };
        if (err.type === "provider.free-limit" || err.type === "provider.rate-limit" || /free usage limit|rate.?limit/i.test(err.message ?? "")) {
          const wait = err.retryAfterMs ? ` Bitte nach ca. ${Math.max(1, Math.round(err.retryAfterMs / 60_000))} Minute(n) erneut versuchen oder ein anderes Free-Modell wählen.` : "";
          failure = `Das kostenlose OpenCode-Kontingent ist erreicht.${wait}`;
        } else {
          failure = err.message ? `OpenCode-Free: ${err.message.slice(0, 300)}` : "OpenCode-Free hat einen Fehler gemeldet.";
        }
        child.kill("SIGTERM");
      }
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
    child.on("error", (e) => finish(new CliError(`OpenCode lässt sich nicht starten (${e.message}). Ist OpenCode installiert?`, spends())));
    child.on("close", (code) => {
      handle(buf);
      const cost = spends();
      if (failure) return finish(new CliError(failure, cost));
      if (!text.trim()) return finish(new CliError(`OpenCode-Free hat nichts geliefert (Exit ${code}). ${stderr.trim().slice(-300)}`, cost));
      const structured = extractJsonValue(text);
      finish(null, { text, structured, toolUses, sourceUrls: [...sourceUrls], cost });
    });

    child.stdin.end(fullPrompt);
  });
}

/** Für die Einstellungen: Ist die OpenCode-CLI vorhanden? */
export function openCodeStatus(): Promise<{ ok: boolean; version?: string; error?: string }> {
  return new Promise((resolve) => {
    execFile(openCodeBin(), ["--version"], { cwd: os.tmpdir(), timeout: 20_000 }, (err, stdout) => {
      if (err && !stdout?.trim()) return resolve({ ok: false, error: "OpenCode wurde auf diesem Mac nicht gefunden. Für den Free-Modus OpenCode installieren (opencode.ai) und einmal starten." });
      resolve({ ok: true, version: stdout.trim() });
    });
  });
}
