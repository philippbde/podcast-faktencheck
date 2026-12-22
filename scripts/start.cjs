const { spawn } = require("node:child_process");
const { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { join, relative } = require("node:path");

const root = join(__dirname, "..");
const build = join(root, ".next");
const PREFIX = ".next-run-";

/** Läuft der Prozess noch, dem ein Laufzeitordner gehört? */
function inUse(dir) {
  let pid;
  try {
    pid = Number(readFileSync(join(dir, "pid"), "utf8"));
  } catch {}
  // Ohne PID-Datei (ältere Version oder gerade im Anlegen) erst nach einem Tag aufräumen.
  if (!Number.isInteger(pid) || pid <= 0) return Date.now() - statSync(dir).mtimeMs < 86_400_000;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// Nach einem Absturz bleiben Kopien des Builds liegen.
for (const name of readdirSync(root)) {
  if (!name.startsWith(PREFIX)) continue;
  try {
    if (!inUse(join(root, name))) rmSync(join(root, name), { recursive: true, force: true });
  } catch (error) {
    console.warn(`Alter Laufzeitordner ${name} konnte nicht entfernt werden: ${error.message}`);
  }
}

const runtime = mkdtempSync(join(root, PREFIX));
writeFileSync(join(runtime, "pid"), String(process.pid));
const buildId = join(build, "BUILD_ID");
const buildLock = join(build, "lock");
const skip = new Set(["build", "cache", "dev", "diagnostics", "trace", "trace-build", "types"]);

function cleanup() {
  rmSync(runtime, { recursive: true, force: true });
}

process.once("exit", cleanup);

try {
  if (!existsSync(buildId) || existsSync(buildLock)) {
    throw new Error("Ein abgeschlossener Produktionsbuild fehlt. Führe zuerst npm run build aus.");
  }
  const expectedBuild = readFileSync(buildId, "utf8");
  cpSync(build, runtime, {
    recursive: true,
    filter: (source) => !skip.has(relative(build, source)),
  });
  if (existsSync(buildLock) || readFileSync(buildId, "utf8") !== expectedBuild) {
    throw new Error("Der Produktionsbuild wurde beim Start ersetzt. Starte die App nach dem Build erneut.");
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const server = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", ...process.argv.slice(2)], {
  cwd: root,
  env: { ...process.env, PODCAST_RUNTIME_DIST_DIR: relative(root, runtime) },
  stdio: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.kill(signal));
}
server.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
server.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
