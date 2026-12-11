const { spawn } = require("node:child_process");
const { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { join, relative } = require("node:path");

const root = join(__dirname, "..");
const build = join(root, ".next");
const runtime = mkdtempSync(join(root, ".next-run-"));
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
