import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { getSettings } from "./settings";
import { liveListenUrl } from "./deepgram";

/** Das lokale Relay gehört zur Aufnahme und überlebt einen Neustart des Next.js-Prozesses. */
export function openLiveRelay(origin: string, signal: AbortSignal): Promise<{ url: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(process.cwd(), "scripts/live-relay.cjs")], {
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(fail, 4000);

    function fail() {
      cleanup();
      child.kill();
      reject(new Error("Das lokale Deepgram-Relay konnte nicht gestartet werden."));
    }
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", fail);
      child.removeListener("exit", fail);
      lines.close();
      child.stdout.destroy();
    }

    child.on("error", fail);
    child.once("exit", fail);
    child.stdin.on("error", fail);
    signal.addEventListener("abort", fail, { once: true });
    if (signal.aborted) return fail();
    lines.once("line", (line) => {
      const { url } = JSON.parse(line) as { url: string };
      cleanup();
      child.unref();
      resolve({ url });
    });
    child.stdin.end(JSON.stringify({ origin, key: getSettings().deepgramKey, upstreamUrl: liveListenUrl() }));
  });
}
