/**
 * QuantOS v3.0 — 1-Command GitHub Organization Publisher
 *
 * Publishes all 11 independent local QuantOS repositories under `C:\antigravity\quant-os\`
 * to your GitHub organization (default: `quantrinitylab`) via the GitHub REST API + git push.
 *
 * Usage:
 *   # Safe preview (no network / no token needed):
 *   node C:\antigravity\quant-os\quant-platform\infra\publish-github.mjs --dry-run
 *
 *   # Live publish (private repos by default; pass --public to make public):
 *   $env:GITHUB_TOKEN="ghp_..."
 *   node C:\antigravity\quant-os\quant-platform\infra\publish-github.mjs --org=quantrinitylab
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const QUANT_OS_ROOT = path.resolve(__dirname, "..", "..");

const REPOS = [
  "quant-platform",
  "quant-cloud",
  "quant-mail",
  "quant-drive",
  "quant-pim",
  "quant-dev",
  "quant-workplace",
  "quant-ai",
  "quant-chat",
  "quant-studio",
  "quant-social",
];

function parseArgs(argv) {
  const opts = {
    dryRun: argv.includes("--dry-run"),
    isPublic: argv.includes("--public"),
    org: process.env.QUANT_GITHUB_ORG || "quantrinitylab",
  };
  for (const arg of argv) {
    if (arg.startsWith("--org=")) opts.org = arg.slice("--org=".length).trim();
  }
  return opts;
}

function git(repoDir, args) {
  return execFileSync("git", ["-C", repoDir, ...args], { encoding: "utf8" }).trim();
}

async function ensureGitHubRepo(org, repoName, description, isPrivate, token) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "QuantOS-Publisher/3.0",
    "content-type": "application/json",
  };

  const check = await fetch(`https://api.github.com/repos/${encodeURIComponent(org)}/${encodeURIComponent(repoName)}`, {
    headers,
  });
  if (check.status === 200) {
    return { created: false, url: `https://github.com/${org}/${repoName}.git` };
  }

  // Try org endpoint first; fall back to authenticated user repos if org is a personal handle
  let create = await fetch(`https://api.github.com/orgs/${encodeURIComponent(org)}/repos`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: repoName,
      description,
      private: isPrivate,
      has_issues: true,
      has_projects: false,
      auto_init: false,
    }),
  });

  if (create.status === 404) {
    create = await fetch("https://api.github.com/user/repos", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: repoName,
        description,
        private: isPrivate,
        auto_init: false,
      }),
    });
  }

  if (!create.ok) {
    const errText = await create.text();
    throw new Error(`Failed creating ${org}/${repoName} (${create.status}): ${errText}`);
  }
  const created = await create.json();
  return { created: true, url: created.clone_url || `https://github.com/${org}/${repoName}.git` };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";

  console.log("========================================================================");
  console.log(` QUANT-OS v3.0 GITHUB PUBLISHER | Org: ${opts.org} | Mode: ${opts.dryRun ? "DRY-RUN" : "LIVE"}`);
  console.log("========================================================================");

  if (!opts.dryRun && !token) {
    console.error("ERROR: GITHUB_TOKEN (or GH_TOKEN) is required for live publishing. Re-run with --dry-run to preview.");
    process.exit(1);
  }

  for (const repoName of REPOS) {
    const repoDir = path.join(QUANT_OS_ROOT, repoName);
    const manifestPath = path.join(repoDir, "REPO_MANIFEST.json");
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Missing REPO_MANIFEST.json in ${repoDir}`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const branch = git(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const sha = git(repoDir, ["rev-parse", "--short", "HEAD"]);
    const dirty = git(repoDir, ["status", "--porcelain"]);
    const targetUrl = `https://github.com/${opts.org}/${repoName}.git`;

    if (dirty && !opts.dryRun) {
      throw new Error(`Refusing to publish dirty repo '${repoName}'. Commit all changes first.`);
    }

    if (opts.dryRun) {
      console.log(`  [DRY-RUN] ${repoName.padEnd(16)} (${branch}@${sha}${dirty ? " DIRTY" : " clean"}) -> ${targetUrl} (${opts.isPublic ? "public" : "private"})`);
      continue;
    }

    const res = await ensureGitHubRepo(
      opts.org,
      repoName,
      manifest.description || `QuantOS v3.0 ${repoName}`,
      !opts.isPublic,
      token,
    );
    const authPushUrl = `https://x-access-token:${token}@github.com/${opts.org}/${repoName}.git`;
    try {
      git(repoDir, ["remote", "set-url", "origin", targetUrl]);
    } catch {
      git(repoDir, ["remote", "add", "origin", targetUrl]);
    }
    git(repoDir, ["push", "-u", authPushUrl, "main"]);
    console.log(`  [PUSHED ] ${repoName.padEnd(16)} (${branch}@${sha}) -> ${res.url} (${res.created ? "created" : "updated"})`);
  }

  console.log("------------------------------------------------------------------------");
  console.log(`Total repositories processed: ${REPOS.length} / 11 (${opts.dryRun ? "DRY-RUN PASS" : "LIVE PUSH COMPLETE"})`);
}

main().catch((err) => {
  console.error("PUBLISH FAILED:", err.message || err);
  process.exit(1);
});
