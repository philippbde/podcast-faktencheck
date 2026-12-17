import type { NextConfig } from "next";
import { execSync } from "node:child_process";

/** Commit des Builds; im Aufrufprotokoll die Prompt-Version (Prompts sind Code). */
function commit() {
  try {
    const sha = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const dirty = execSync("git status --porcelain --untracked-files=no", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return dirty ? `${sha}+` : sha;
  } catch {
    return "";
  }
}

function buildVersion() {
  try {
    return execSync("git describe --tags --always --dirty=+", {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return process.env.npm_package_version ?? "";
  }
}

const nextConfig: NextConfig = {
  distDir: process.env.PODCAST_RUNTIME_DIST_DIR ?? ".next",
  devIndicators: false,
  env: { APP_COMMIT: commit(), APP_VERSION: buildVersion() },
  experimental: {
    // Der Build-Cache über Neustarts hinweg führte nach jedem Neustart des Dev-Servers
    // zu einer Endlos-Neuladeschleife im offenen Tab.
    turbopackFileSystemCacheForDev: false,
  },
};

export default nextConfig;
