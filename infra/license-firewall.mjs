#!/usr/bin/env node
/**
 * QuantOS v3.0 — License, Commercial EE-Path, Secret Diff & ADR-031 Firewall
 *
 * Enforces (fail-closed, exit code 1):
 *   1. Permissive License Allowlist (blocks linked AGPL, GPL, BSL/BUSL, SSPL, RSAL, EUPL, UNLICENSED, missing)
 *   2. Banned Projects from OSS_CATALOG.md §2 (openim-sdk-core, SearXNG, openobserve, AFFiNE,
 *      artcraft-services, Stalwart, Forgejo, Grafana, MinIO, BlockNote xl-*, Immich, PeerTube,
 *      Pixelfed, Plane, Twenty, Element X, GitNex, Lago, Typesense, HashiCorp Vault, Redis >=7.4, etc.)
 *   3. Commercial `ee/` and `enterprise/` directory & source-import blocker
 *   4. Secret scan on git diffs (`^+` lines + added `.env`/key files)
 *   5. ADR-031 guard ensuring zero consumer/admin/launcher UI apps live inside `quant-platform`
 *   6. Optional CycloneDX JSON SBOM export (`--sbom-out <path>`)
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_LICENSES,
  BANNED_LICENSE_PATTERNS,
  checkBannedProject as baseCheckBannedProject,
  evaluateSpdxExpression,
} from '../tools/license-firewall/check-licenses.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const FIREWALL_TOOL_VERSION = '1.0.0';

export const CATALOG_BANNED_PROJECTS = [
  { id: 'openim-sdk-core', match: /(^|[/@._-])openim-sdk-core($|[/@._-])/i },
  { id: 'openimsdk/openim-sdk-core', match: /openimsdk\/openim-sdk-core/i },
  { id: 'searxng', match: /(^|[/@._-])searxng($|[/@._-])/i },
  { id: 'openobserve', match: /(^|[/@._-])openobserve($|[/@._-])/i },
  { id: 'toeverything/AFFiNE', match: /(^|[/])toeverything\/affine($|[:/])/i },
  { id: '@affine/*', match: /^@affine\//i },
  { id: 'affine', match: /^affine$/i },
  { id: 'artcraft-services', match: /artcraft-services/i },
  { id: 'blocknote/xl-*', match: /(^|[/@._-])@?blocknote\/xl-/i },
  { id: 'blocknote-xl-*', match: /blocknote[-_.]xl-/i },
  { id: 'stalwart', match: /(^|[/@._-])stalwart(labs)?($|[/@._-])/i },
  { id: 'forgejo', match: /(^|[/@._-])forgejo($|[/@._-])/i },
  { id: 'grafana', match: /(^|[/@._-])grafana($|[/@._-])/i },
  { id: 'minio-server', match: /(^|[/])(minio\/minio|quay\.io\/minio\/minio|bitnami\/minio)($|[:/])/i },
  { id: 'minio', match: /^minio$/i },
  { id: 'immich', match: /(^|[/@._-])immich($|[/@._-])/i },
  { id: 'peertube', match: /(^|[/@._-])peertube($|[/@._-])/i },
  { id: 'pixelfed', match: /(^|[/@._-])pixelfed($|[/@._-])/i },
  { id: 'makeplane/plane', match: /(^|[/])makeplane\/plane($|[:/])/i },
  { id: 'plane', match: /^plane$/i },
  { id: 'twentyhq/twenty', match: /(^|[/])twentyhq\/twenty($|[:/])/i },
  { id: 'element-x', match: /(^|[/@._-])element-x($|[/@._-])/i },
  { id: 'element-hq/element-x', match: /element-hq\/element-x/i },
  { id: 'gitnex', match: /(^|[/@._-])gitnex($|[/@._-])/i },
  { id: 'hashicorp/vault', match: /(^|[/])hashicorp\/vault($|[:/])/i },
  { id: 'lago', match: /(^|[/@._-])(get)?lago($|[/@._-])/i },
  { id: 'typesense', match: /(^|[/@._-])typesense($|[/@._-])/i },
  { id: 'go-livepeer', match: /(^|[/@._-])go-livepeer($|[/@._-])/i },
  { id: 'livepeer/go-livepeer', match: /livepeer\/go-livepeer/i },
  { id: 'alpaca-network/perplexica', match: /alpaca-network\/perplexica/i },
  { id: 'perplexica', match: /(^|[/@._-])perplexica($|[/@._-])/i },
  // Phase 1 OSS-harvest (Western + Chinese) quarantined projects.
  { id: 'cherry-studio', match: /(^|[/@._-])cherry-studio($|[/@._-])/i },
  { id: 'lobehub/lobehub', match: /(^|[/@._-])lobehub($|[/@._-])/i },
  { id: 'lobe-chat', match: /(^|[/@._-])lobe-chat($|[/@._-])/i },
  { id: 'langgenius/dify', match: /(^|[/@._-])dify($|[/@._-])/i },
  { id: 'OpenBMB/PilotDeck', match: /(^|[/@._-])pilotdeck($|[/@._-])/i },
  { id: 'zaidmukaddam/scira', match: /(^|[/@._-])scira($|[/@._-])/i },
  { id: 'khoj-ai/khoj', match: /(^|[/@._-])khoj($|[/@._-])/i },
  { id: 'opendatalab/MinerU', match: /(^|[/@._-])mineru($|[/@._-])/i },
  { id: 'omnivoice', match: /(^|[/@._-])omnivoice($|[/@._-])/i },
];

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.turbo',
  'coverage',
  'target',
  '.venv',
  '__pycache__',
]);

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
]);

const COMMERCIAL_DIR_NAMES = new Set([
  'ee',
  'enterprise',
  'commercial',
  'premium',
  'proprietary',
]);

function isCommercialSpecifier(specifier) {
  if (typeof specifier !== 'string' || specifier.length === 0) return false;
  return (
    /(?:^|\/)(?:ee|enterprise|commercial|premium|proprietary)(?:\/|$)/i.test(specifier) ||
    /^@[^/]+\/(?:ee|enterprise|commercial|premium|proprietary)(?:\/|$)/i.test(specifier) ||
    /\.ee(?:\.|$)/i.test(specifier)
  );
}

const ADR031_FORBIDDEN_DIRS = new Set([
  'apps',
  'web',
  'frontend',
  'mobile',
  'ui',
  'clients',
  'ops-portal',
  'admin',
  'admin-console',
  'launcher',
  'quant-workplace',
  'quant-admin',
  'quant-y',
  'quanty',
  'quant-chat',
  'quant-mail',
  'quant-zing',
  'quant-wave',
  'quant-cooks',
  'quant-studio',
  'quant-drive',
  'quant-pim',
  'quant-gram',
  'quant-tube',
  'quant-max',
  'quant-ads',
  'quant-browser',
  'quant-sites',
  'quant-commerce',
  'quant-pay-ui',
  'quant-store',
]);

const ADR031_FORBIDDEN_UI_DEPS = new Set([
  'next',
  'react',
  'react-dom',
  'react-native',
  'expo',
  'vite',
  '@vitejs/plugin-react',
  '@vitejs/plugin-vue',
  '@tauri-apps/api',
  'electron',
  'svelte',
  'vue',
  'nuxt',
  'astro',
  'solid-js',
  '@angular/core',
  'tailwindcss',
]);

const ADR031_FORBIDDEN_FILE_PATTERNS = [
  /\.(tsx|jsx|vue|svelte)$/i,
  /^next\.config\./i,
  /^vite\.config\./i,
  /^app\.config\.(js|ts|mjs|cjs)$/i,
  /^index\.html$/i,
];

const SECRET_PATTERNS = [
  {
    id: 'PRIVATE_KEY',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
    allowDummyInTests: false,
  },
  {
    id: 'AWS_ACCESS_KEY',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
    allowDummyInTests: true,
  },
  {
    id: 'GITHUB_TOKEN',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
    allowDummyInTests: false,
  },
  {
    id: 'SLACK_TOKEN',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/,
    allowDummyInTests: false,
  },
  {
    id: 'STRIPE_LIVE_KEY',
    regex: /\b(?:sk|rk)_live_[0-9a-zA-Z]{24,}\b/,
    allowDummyInTests: false,
  },
  {
    id: 'ANTHROPIC_API_KEY',
    regex: /\bsk-ant-api03-[A-Za-z0-9_-]{20,}\b/,
    allowDummyInTests: true,
  },
  {
    id: 'OPENAI_PROJ_KEY',
    regex: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/,
    allowDummyInTests: true,
  },
  {
    id: 'GOOGLE_API_KEY',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/,
    allowDummyInTests: true,
  },
  {
    id: 'CLOUDFLARE_TOKEN_ASSIGNMENT',
    regex: /\b(?:CF_API_TOKEN|CLOUDFLARE_API_TOKEN)\s*[:=]\s*['"][A-Za-z0-9_-]{30,}['"]/,
    allowDummyInTests: true,
  },
];

const DUMMY_MARKER_RE = /(EXAMPLE|DUMMY|MOCK|FAKE|TEST|PLACEHOLDER|9876543210|00000000)/i;
const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures?)\/|\.(?:test|spec)\.[a-z0-9]+$/i;

export function checkBannedProject(identifier, options = {}) {
  if (typeof identifier !== 'string' || identifier.trim().length === 0) {
    return null;
  }
  const trimmed = identifier.trim();

  // Apache-2.0/MIT Go utility crates under github.com/minio/* (e.g. minio-go, sha256-simd, crc64nvme, md5-simd, minlz)
  // — not the AGPL-3.0 MinIO server (`minio/minio` / `github.com/minio/minio`).
  if (/^(?:github\.com\/)?minio\/(?!minio(?:$|\/|@))[a-z0-9._-]+(?:\/|$)/i.test(trimmed)) {
    return null;
  }

  for (const rule of CATALOG_BANNED_PROJECTS) {
    if (rule.match.test(trimmed)) {
      return rule.id;
    }
  }

  const baseMatch = baseCheckBannedProject(trimmed, options);
  if (baseMatch) {
    return baseMatch;
  }

  return null;
}

function walkRepo(rootDir, { onDir, onFile }) {
  function visit(dir, relDir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (onDir) onDir(fullPath, relPath, entry.name);
        visit(fullPath, relPath);
      } else if (entry.isFile()) {
        if (onFile) onFile(fullPath, relPath, entry.name);
      }
    }
  }
  visit(rootDir, '');
}

function detectRootLicense(repoDir) {
  for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
    const p = path.join(repoDir, name);
    if (!fs.existsSync(p)) continue;
    try {
      const head = fs.readFileSync(p, 'utf8').slice(0, 1500);
      if (/Permission is hereby granted, free of charge/i.test(head) || /\bMIT License\b/i.test(head)) {
        return 'MIT';
      }
      if (/Apache License,\s*Version 2\.0/i.test(head)) {
        return 'Apache-2.0';
      }
      if (/AGPL|GNU AFFERO GENERAL PUBLIC LICENSE/i.test(head)) {
        return 'AGPL-3.0';
      }
      if (/GNU GENERAL PUBLIC LICENSE/i.test(head) && !/LESSER GENERAL PUBLIC LICENSE/i.test(head)) {
        return 'GPL-3.0';
      }
    } catch {
      return null;
    }
  }
  return null;
}

function extractComposeImages(content) {
  const images = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const withoutComment = lines[i].replace(/#.*$/, '');
    const match = /^\s*image\s*:\s*['"]?([^'"\s]+)['"]?\s*$/i.exec(withoutComment);
    if (match?.[1]) {
      images.push({ image: match[1], line: i + 1 });
    }
  }
  return images;
}

function extractDockerfileImages(content) {
  const images = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const withoutComment = lines[i].replace(/#.*$/, '').trim();
    const match = /^FROM\s+(?:--platform=\S+\s+)?([^\s]+)(?:\s+AS\s+\S+)?$/i.exec(withoutComment);
    if (match?.[1] && !/^scratch$/i.test(match[1])) {
      images.push({ image: match[1], line: i + 1 });
    }
  }
  return images;
}

function extractPnpmLockPackages(content) {
  const pkgs = new Set();
  const lines = content.split(/\r?\n/);
  let inPackages = false;
  for (const line of lines) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^\S/.test(line)) {
      inPackages = false;
    }
    if (!inPackages) continue;
    // pnpm v9: "  '@scope/name@1.2.3':" or "  pkg@1.2.3:" or pnpm v6: "  /@scope/name@1.2.3:"
    const m = /^\s{2}['"]?\/?((?:@[^/@'\s:]+\/)?[^/@'\s:(]+)@[^:'"\s]+['"]?:\s*$/.exec(line);
    if (m?.[1]) {
      pkgs.add(m[1]);
    }
  }
  return [...pkgs];
}

function extractGoModModules(content) {
  const mods = [];
  const lines = content.split(/\r?\n/);
  let inBlock = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    if (/^require\s*\($/.test(line)) {
      inBlock = true;
      continue;
    }
    if (inBlock && line === ')') {
      inBlock = false;
      continue;
    }
    if (inBlock) {
      const m = /^([^\s]+)\s+v[^\s]+/.exec(line);
      if (m?.[1]) mods.push({ module: m[1], line: i + 1 });
    } else {
      const m = /^require\s+([^\s]+)\s+v[^\s]+/.exec(line);
      if (m?.[1]) mods.push({ module: m[1], line: i + 1 });
    }
  }
  return mods;
}

function extractCargoPackagesAndLicense(content) {
  const result = { license: null, deps: [] };
  const lines = content.split(/\r?\n/);
  let section = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].replace(/#.*$/, '').trim();
    if (!line) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      section = secMatch[1].trim();
      continue;
    }
    if (section === 'package' || section === 'workspace.package') {
      const licMatch = /^license\s*=\s*["']([^"']+)["']/.exec(line);
      if (licMatch?.[1]) result.license = licMatch[1];
    }
    if (section === 'dependencies' || section === 'workspace.dependencies' || section === 'dev-dependencies') {
      const depMatch = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
      if (depMatch?.[1]) result.deps.push({ name: depMatch[1], line: i + 1 });
    }
  }
  return result;
}

export function scanEePathsAndImports(repoDir) {
  const violations = [];

  walkRepo(repoDir, {
    onDir(fullPath, relPath, dirName) {
      const norm = relPath.replace(/\\/g, '/');
      const lowerName = dirName.toLowerCase();
      if (!COMMERCIAL_DIR_NAMES.has(lowerName)) return;
      // Ignore Git object fanout directories (`*.git/objects/ee` or `objects/ee`)
      if (
        /(^|\/)(?:\.git|[^/]+\.git|objects)\/(?:ee|enterprise|commercial|premium|proprietary)$/i.test(norm)
      ) {
        return;
      }
      violations.push({
        type: 'COMMERCIAL_EE_DIR',
        subject: norm,
        file: fullPath,
        message: `Commercial directory "${norm}" (${lowerName}/) is forbidden by QuantOS License Firewall`,
      });
    },
    onFile(fullPath, relPath, fileName) {
      const ext = path.extname(fileName).toLowerCase();
      const norm = relPath.replace(/\\/g, '/');
      const isFirewallSelf =
        norm.startsWith('infra/license-firewall') ||
        norm.startsWith('tools/license-firewall');

      // Commercial filename suffix pattern (`*.ee.*`), e.g. billing.ee.ts.
      if (!isFirewallSelf && /\.ee\./i.test(fileName)) {
        violations.push({
          type: 'COMMERCIAL_EE_FILE',
          subject: norm,
          file: fullPath,
          message: `Forbidden commercial filename pattern "*.ee.*": ${norm}`,
        });
      }

      if (!SOURCE_EXTENSIONS.has(ext) || isFirewallSelf) return;

      let content;
      try {
        content = fs.readFileSync(fullPath, 'utf8');
      } catch {
        return;
      }

      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        let matched = false;

        if (['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].includes(ext)) {
          const m = /^\s*(?:import\b[^;\n]*\bfrom\s+|import\s*\(|export\b[^;\n]*\bfrom\s+|(?:const|let|var)\s+[^=\n]+=\s*require\s*\()\s*['"`]([^'"`]+)['"`]/.exec(line);
          if (m && isCommercialSpecifier(m[1])) {
            matched = true;
          }
        } else if (ext === '.py') {
          if (
            /^\s*(?:from\s+(?:[a-zA-Z0-9_]+\.)*(?:ee|enterprise|commercial|premium|proprietary)(?:\.[a-zA-Z0-9_.*]+)?\s+import|import\s+(?:[a-zA-Z0-9_]+\.)*(?:ee|enterprise|commercial|premium|proprietary)(?:\.[a-zA-Z0-9_]+)?(?:\s|$|,))/.test(line)
          ) {
            matched = true;
          }
        } else if (ext === '.go') {
          if (/^\s*(?:import\s+)?(?:[a-zA-Z0-9_.]+\s+)?["'][^"']*\/(?:ee|enterprise|commercial|premium|proprietary)(?:\/[^"']*)?["']/.test(line)) {
            matched = true;
          }
        } else if (ext === '.rs') {
          if (
            /^\s*(?:pub\s+)?mod\s+(?:ee|enterprise|commercial|premium|proprietary)\s*;/.test(line) ||
            /\b(?:crate|super|self)::(?:ee|enterprise|commercial|premium|proprietary)::/.test(line)
          ) {
            matched = true;
          }
        }

        if (matched) {
          violations.push({
            type: 'COMMERCIAL_EE_IMPORT',
            subject: `${norm}:${i + 1}`,
            file: `${fullPath}:${i + 1}`,
            message: `Forbidden import/reference to commercial ee/enterprise/commercial/premium/proprietary path: ${line.trim()}`,
          });
        }
      }
    },
  });

  return violations;
}

export function scanAdr031(repoDir) {
  const violations = [];

  walkRepo(repoDir, {
    onDir(fullPath, relPath, dirName) {
      const norm = relPath.replace(/\\/g, '/');
      if (ADR031_FORBIDDEN_DIRS.has(dirName.toLowerCase())) {
        violations.push({
          type: 'ADR031_FORBIDDEN_APP_DIR',
          subject: norm,
          file: fullPath,
          message: `ADR-031 violation: consumer/admin/launcher directory "${norm}" must live in its own standalone repo, not inside quant-platform`,
        });
      }
    },
    onFile(fullPath, relPath, fileName) {
      const norm = relPath.replace(/\\/g, '/');
      for (const pat of ADR031_FORBIDDEN_FILE_PATTERNS) {
        if (pat.test(fileName)) {
          violations.push({
            type: 'ADR031_FORBIDDEN_UI_FILE',
            subject: norm,
            file: fullPath,
            message: `ADR-031 violation: UI application file "${norm}" must not live inside quant-platform`,
          });
          break;
        }
      }

      if (fileName === 'package.json') {
        try {
          const pkg = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
          const depGroups = [
            pkg.dependencies,
            pkg.devDependencies,
            pkg.peerDependencies,
            pkg.optionalDependencies,
          ];
          for (const group of depGroups) {
            if (!group || typeof group !== 'object') continue;
            for (const dep of Object.keys(group)) {
              if (ADR031_FORBIDDEN_UI_DEPS.has(dep)) {
                violations.push({
                  type: 'ADR031_FORBIDDEN_UI_DEPENDENCY',
                  subject: `${norm} -> ${dep}`,
                  file: fullPath,
                  message: `ADR-031 violation: UI framework dependency "${dep}" is forbidden inside quant-platform (${norm})`,
                });
              }
            }
          }
        } catch {
          // Parse errors are already caught in manifest/package scan
        }
      }
    },
  });

  return violations;
}

function runGit(repoDir, args) {
  return spawnSync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
}

export function scanSecretsOnDiff(repoDir, options = {}) {
  const violations = [];
  const inside = runGit(repoDir, ['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') {
    return { scannedLines: 0, violations };
  }

  const diffChunks = [];
  const diffBase = options.diffBase?.trim();
  const diffHead = options.diffHead?.trim() || 'HEAD';

  if (diffBase && !/^0+$/.test(diffBase)) {
    const r = runGit(repoDir, ['diff', '--unified=0', `${diffBase}...${diffHead}`]);
    if (r.status === 0 && r.stdout) diffChunks.push(r.stdout);
  } else {
    // Check working tree + staged + latest commit if present
    const unstaged = runGit(repoDir, ['diff', '--unified=0']);
    if (unstaged.status === 0 && unstaged.stdout) diffChunks.push(unstaged.stdout);

    const staged = runGit(repoDir, ['diff', '--cached', '--unified=0']);
    if (staged.status === 0 && staged.stdout) diffChunks.push(staged.stdout);

    const hasPrev = runGit(repoDir, ['rev-parse', '--verify', 'HEAD~1']);
    if (hasPrev.status === 0) {
      const lastCommit = runGit(repoDir, ['diff', '--unified=0', 'HEAD~1', 'HEAD']);
      if (lastCommit.status === 0 && lastCommit.stdout) diffChunks.push(lastCommit.stdout);
    } else {
      const rootCommit = runGit(repoDir, ['show', '--format=', '--unified=0', 'HEAD']);
      if (rootCommit.status === 0 && rootCommit.stdout) diffChunks.push(rootCommit.stdout);
    }
  }

  let scannedLines = 0;
  const seen = new Set();

  for (const chunk of diffChunks) {
    let currentFile = '(unknown)';
    for (const rawLine of chunk.split(/\r?\n/)) {
      if (rawLine.startsWith('diff --git ')) {
        const m = /^diff --git a\/.+ b\/(.+)$/.exec(rawLine);
        currentFile = m?.[1] ?? '(unknown)';
        continue;
      }
      if (rawLine.startsWith('new file mode ')) {
        if (/(?:^|\/)(?:\.env(?:\.local|\.prod.*)?|[^/]+\.(?:pem|key|p12|pfx)|founder-admin\.credentials\.json)$/i.test(currentFile)) {
          const key = `FILE:${currentFile}`;
          if (!seen.has(key)) {
            seen.add(key);
            violations.push({
              type: 'SECRET_FILE_ADDED',
              subject: currentFile,
              file: path.join(repoDir, currentFile),
              message: `Sensitive secret/key file added in diff: ${currentFile}`,
            });
          }
        }
        continue;
      }
      if (!rawLine.startsWith('+') || rawLine.startsWith('+++ ')) {
        continue;
      }

      // Skip firewall self-definitions of secret regexes
      if (
        currentFile.startsWith('infra/license-firewall') ||
        currentFile.startsWith('tools/license-firewall')
      ) {
        continue;
      }

      const added = rawLine.slice(1);
      scannedLines += 1;

      const isTestFile = TEST_FILE_RE.test(currentFile);
      for (const pat of SECRET_PATTERNS) {
        if (!pat.regex.test(added)) continue;
        if (isTestFile && pat.allowDummyInTests && DUMMY_MARKER_RE.test(added)) {
          continue;
        }
        const key = `${pat.id}:${currentFile}:${added.slice(0, 80)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        violations.push({
          type: 'SECRET_LEAK_IN_DIFF',
          subject: `${pat.id} in ${currentFile}`,
          file: path.join(repoDir, currentFile),
          message: `Potential ${pat.id} detected on added diff line in ${currentFile}`,
        });
      }
    }
  }

  return { scannedLines, violations };
}

export function auditRepo(repoDir, options = {}) {
  const resolved = path.resolve(repoDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Target repository directory does not exist: ${resolved}`);
  }

  const manifestPath = path.join(resolved, 'REPO_MANIFEST.json');
  let manifestData = null;
  if (fs.existsSync(manifestPath)) {
    try {
      manifestData = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      manifestData = null;
    }
  }

  const repoName = options.repoName || manifestData?.name || path.basename(resolved);
  const strictManifests = options.strictManifests ?? false;
  const enforceAdr031 = options.adr031 ?? repoName === 'quant-platform';
  const enforceSecretScan = options.secretScan ?? false;

  const violations = [];
  const components = [];
  const stats = {
    repoName,
    rootDir: resolved,
    upstreamsChecked: 0,
    packagesChecked: 0,
    lockfilesChecked: 0,
    goModulesChecked: 0,
    cargoDepsChecked: 0,
    composeImagesChecked: 0,
    dockerfileImagesChecked: 0,
    diffLinesScanned: 0,
  };

  const rootLicense = detectRootLicense(resolved);

  // 1. REPO_MANIFEST.json
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (!Array.isArray(manifest.upstreams)) {
        violations.push({
          type: 'INVALID_MANIFEST',
          subject: repoName,
          file: manifestPath,
          message: 'REPO_MANIFEST.json is missing an upstreams array',
        });
      } else {
        for (const upstream of manifest.upstreams) {
          stats.upstreamsChecked += 1;
          const banned = checkBannedProject(upstream?.repo ?? '');
          if (banned) {
            violations.push({
              type: 'BANNED_PROJECT',
              subject: upstream.repo,
              file: manifestPath,
              message: `Upstream "${upstream.repo}" matches banned project "${banned}"`,
            });
          }
          const lic = evaluateSpdxExpression(upstream?.license);
          if (!lic.allowed) {
            violations.push({
              type: lic.banned ? 'BANNED_LICENSE' : 'DISALLOWED_LICENSE',
              subject: `${upstream?.repo ?? '(unknown)'} (${upstream?.license ?? 'MISSING'})`,
              file: manifestPath,
              message: lic.reason,
            });
          }
          components.push({
            type: 'library',
            name: String(upstream?.repo ?? 'unknown'),
            license: String(upstream?.license ?? 'UNKNOWN'),
            source: 'REPO_MANIFEST.json',
          });
        }
      }
    } catch (err) {
      violations.push({
        type: 'PARSE_ERROR',
        subject: 'REPO_MANIFEST.json',
        file: manifestPath,
        message: `Failed to parse REPO_MANIFEST.json: ${err.message}`,
      });
    }
  } else if (strictManifests) {
    violations.push({
      type: 'MISSING_MANIFEST',
      subject: repoName,
      file: manifestPath,
      message: 'Missing required REPO_MANIFEST.json',
    });
  }

  // 2. Packages, lockfiles, Go/Cargo manifests, Dockerfiles, compose files
  walkRepo(resolved, {
    onFile(fullPath, relPath, fileName) {
      if (fileName === 'package.json') {
        stats.packagesChecked += 1;
        try {
          const pkg = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
          const pkgLabel = pkg.name ?? relPath;
          const rawLic = pkg.license ?? pkg.licenses;
          const isFirstPartyPrivate =
            pkg.private === true &&
            typeof pkg.name === 'string' &&
            /^(@quant\/|@quant-os\/|quant-)/i.test(pkg.name);
          const isAnonymousRootBuildPkg =
            relPath === 'package.json' &&
            pkg.name === undefined &&
            pkg.version === undefined &&
            rootLicense !== null;

          if (rawLic !== undefined || (!isFirstPartyPrivate && !isAnonymousRootBuildPkg)) {
            const licCheck = evaluateSpdxExpression(rawLic);
            if (!licCheck.allowed) {
              violations.push({
                type: licCheck.banned ? 'BANNED_LICENSE' : 'DISALLOWED_LICENSE',
                subject: `${pkgLabel} (${pkg.license ?? 'MISSING'})`,
                file: fullPath,
                message: licCheck.reason,
              });
            }
          } else if (isAnonymousRootBuildPkg) {
            const licCheck = evaluateSpdxExpression(rootLicense);
            if (!licCheck.allowed) {
              violations.push({
                type: licCheck.banned ? 'BANNED_LICENSE' : 'DISALLOWED_LICENSE',
                subject: `${pkgLabel} (root LICENSE: ${rootLicense})`,
                file: fullPath,
                message: licCheck.reason,
              });
            }
          }

          components.push({
            type: 'application',
            name: String(pkgLabel),
            version: String(pkg.version ?? '0.0.0'),
            license: String(rawLic ?? (isFirstPartyPrivate ? 'MIT (private)' : rootLicense ?? 'UNKNOWN')),
            source: relPath.replace(/\\/g, '/'),
          });

          const depGroups = [
            pkg.dependencies,
            pkg.devDependencies,
            pkg.peerDependencies,
            pkg.optionalDependencies,
          ];
          for (const group of depGroups) {
            if (!group || typeof group !== 'object') continue;
            for (const [depName, depVer] of Object.entries(group)) {
              const bannedDep = checkBannedProject(depName);
              if (bannedDep) {
                violations.push({
                  type: 'BANNED_DEPENDENCY',
                  subject: depName,
                  file: fullPath,
                  message: `Dependency "${depName}" in ${pkgLabel} matches banned project "${bannedDep}"`,
                });
              }
              components.push({
                type: 'library',
                name: depName,
                version: String(depVer),
                source: relPath.replace(/\\/g, '/'),
              });
            }
          }
        } catch (err) {
          violations.push({
            type: 'PARSE_ERROR',
            subject: relPath,
            file: fullPath,
            message: `Failed to parse package.json: ${err.message}`,
          });
        }
      } else if (fileName === 'pnpm-lock.yaml') {
        stats.lockfilesChecked += 1;
        try {
          const lockPkgs = extractPnpmLockPackages(fs.readFileSync(fullPath, 'utf8'));
          for (const pkgName of lockPkgs) {
            const banned = checkBannedProject(pkgName);
            if (banned) {
              violations.push({
                type: 'BANNED_LOCKFILE_DEPENDENCY',
                subject: pkgName,
                file: fullPath,
                message: `Locked package "${pkgName}" in ${relPath} matches banned project "${banned}"`,
              });
            }
          }
        } catch (err) {
          violations.push({
            type: 'PARSE_ERROR',
            subject: relPath,
            file: fullPath,
            message: `Failed to read pnpm-lock.yaml: ${err.message}`,
          });
        }
      } else if (fileName === 'go.mod') {
        try {
          const mods = extractGoModModules(fs.readFileSync(fullPath, 'utf8'));
          for (const entry of mods) {
            stats.goModulesChecked += 1;
            const banned = checkBannedProject(entry.module);
            if (banned) {
              violations.push({
                type: 'BANNED_GO_MODULE',
                subject: entry.module,
                file: `${fullPath}:${entry.line}`,
                message: `Go module "${entry.module}" matches banned project "${banned}"`,
              });
            }
          }
        } catch (err) {
          violations.push({
            type: 'PARSE_ERROR',
            subject: relPath,
            file: fullPath,
            message: `Failed to parse go.mod: ${err.message}`,
          });
        }
      } else if (fileName === 'Cargo.toml') {
        try {
          const parsed = extractCargoPackagesAndLicense(fs.readFileSync(fullPath, 'utf8'));
          if (parsed.license) {
            const licCheck = evaluateSpdxExpression(parsed.license);
            if (!licCheck.allowed) {
              violations.push({
                type: licCheck.banned ? 'BANNED_LICENSE' : 'DISALLOWED_LICENSE',
                subject: `${relPath} (${parsed.license})`,
                file: fullPath,
                message: licCheck.reason,
              });
            }
          }
          for (const dep of parsed.deps) {
            stats.cargoDepsChecked += 1;
            const banned = checkBannedProject(dep.name);
            if (banned) {
              violations.push({
                type: 'BANNED_CARGO_CRATE',
                subject: dep.name,
                file: `${fullPath}:${dep.line}`,
                message: `Cargo dependency "${dep.name}" matches banned project "${banned}"`,
              });
            }
          }
        } catch (err) {
          violations.push({
            type: 'PARSE_ERROR',
            subject: relPath,
            file: fullPath,
            message: `Failed to parse Cargo.toml: ${err.message}`,
          });
        }
      } else if (/^docker-compose.*\.ya?ml$/i.test(fileName) || /^compose.*\.ya?ml$/i.test(fileName)) {
        try {
          const images = extractComposeImages(fs.readFileSync(fullPath, 'utf8'));
          for (const entry of images) {
            stats.composeImagesChecked += 1;
            const banned = checkBannedProject(entry.image, { isDockerImage: true });
            if (banned) {
              violations.push({
                type: 'BANNED_IMAGE',
                subject: entry.image,
                file: `${fullPath}:${entry.line}`,
                message: `Container image "${entry.image}" matches banned project "${banned}"`,
              });
            }
            components.push({
              type: 'container',
              name: entry.image,
              source: relPath.replace(/\\/g, '/'),
            });
          }
        } catch (err) {
          violations.push({
            type: 'PARSE_ERROR',
            subject: relPath,
            file: fullPath,
            message: `Failed to read compose file: ${err.message}`,
          });
        }
      } else if (/^Dockerfile(\..*)?$/i.test(fileName)) {
        try {
          const images = extractDockerfileImages(fs.readFileSync(fullPath, 'utf8'));
          for (const entry of images) {
            stats.dockerfileImagesChecked += 1;
            const banned = checkBannedProject(entry.image, { isDockerImage: true });
            if (banned) {
              violations.push({
                type: 'BANNED_BASE_IMAGE',
                subject: entry.image,
                file: `${fullPath}:${entry.line}`,
                message: `Dockerfile base image "${entry.image}" matches banned project "${banned}"`,
              });
            }
          }
        } catch (err) {
          violations.push({
            type: 'PARSE_ERROR',
            subject: relPath,
            file: fullPath,
            message: `Failed to read Dockerfile: ${err.message}`,
          });
        }
      }
    },
  });

  // 3. Commercial ee/ & enterprise/ path/import firewall
  violations.push(...scanEePathsAndImports(resolved));

  // 4. ADR-031 Guard (quant-platform only or when explicitly enabled)
  if (enforceAdr031) {
    violations.push(...scanAdr031(resolved));
  }

  // 5. Secret scan on git diffs
  if (enforceSecretScan) {
    const secretReport = scanSecretsOnDiff(resolved, {
      diffBase: options.diffBase,
      diffHead: options.diffHead,
    });
    stats.diffLinesScanned = secretReport.scannedLines;
    violations.push(...secretReport.violations);
  }

  const totalArtifacts =
    (fs.existsSync(manifestPath) ? 1 : 0) +
    stats.packagesChecked +
    stats.goModulesChecked +
    stats.cargoDepsChecked +
    stats.composeImagesChecked +
    stats.dockerfileImagesChecked;

  if (totalArtifacts === 0) {
    violations.push({
      type: 'EMPTY_SCAN',
      subject: resolved,
      file: resolved,
      message: 'No manifests, package.json, go.mod, Cargo.toml, or container files found under scan root (fail-closed)',
    });
  }

  return {
    ok: violations.length === 0,
    ...stats,
    adr031Enforced: enforceAdr031,
    secretScanEnforced: enforceSecretScan,
    violationCount: violations.length,
    violations,
    sbom: {
      bomFormat: 'CycloneDX',
      specVersion: '1.5',
      version: 1,
      metadata: {
        timestamp: new Date().toISOString(),
        component: { type: 'application', name: repoName },
      },
      components,
    },
  };
}

export function buildFirewallReport(report) {
  const violations = Array.isArray(report?.violations) ? report.violations : [];
  return {
    schemaVersion: '1.0',
    verdict: report?.ok ? 'ALLOW' : 'DENY',
    ok: report?.ok === true,
    repoName: String(report?.repoName ?? 'unknown'),
    stats: {
      upstreamsChecked: Number(report?.upstreamsChecked ?? 0),
      packagesChecked: Number(report?.packagesChecked ?? 0),
      lockfilesChecked: Number(report?.lockfilesChecked ?? 0),
      goModulesChecked: Number(report?.goModulesChecked ?? 0),
      cargoDepsChecked: Number(report?.cargoDepsChecked ?? 0),
      composeImagesChecked: Number(report?.composeImagesChecked ?? 0),
      dockerfileImagesChecked: Number(report?.dockerfileImagesChecked ?? 0),
      diffLinesScanned: Number(report?.diffLinesScanned ?? 0),
    },
    violations: violations.map((v) => ({
      type: String(v?.type ?? 'UNKNOWN'),
      subject: String(v?.subject ?? ''),
      file: String(v?.file ?? ''),
      message: String(v?.message ?? ''),
    })),
    toolVersion: FIREWALL_TOOL_VERSION,
  };
}

function parseArgs(argv) {
  const defaultRoot = path.resolve(__dirname, '..');
  const opts = {
    root: defaultRoot,
    repoName: '',
    strictManifests: false,
    secretScan: false,
    adr031: undefined,
    diffBase: '',
    diffHead: '',
    sbomOut: '',
    reportOut: '',
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--root' && argv[i + 1]) {
      opts.root = path.resolve(argv[++i]);
    } else if (a.startsWith('--root=')) {
      opts.root = path.resolve(a.slice('--root='.length));
    } else if (a === '--repo-name' && argv[i + 1]) {
      opts.repoName = argv[++i];
    } else if (a.startsWith('--repo-name=')) {
      opts.repoName = a.slice('--repo-name='.length);
    } else if (a === '--strict-manifests') {
      opts.strictManifests = true;
    } else if (a === '--secret-scan') {
      opts.secretScan = true;
    } else if (a === '--adr031') {
      opts.adr031 = true;
    } else if (a === '--no-adr031') {
      opts.adr031 = false;
    } else if (a === '--diff-base' && argv[i + 1]) {
      opts.diffBase = argv[++i];
    } else if (a.startsWith('--diff-base=')) {
      opts.diffBase = a.slice('--diff-base='.length);
    } else if (a === '--diff-head' && argv[i + 1]) {
      opts.diffHead = argv[++i];
    } else if (a.startsWith('--diff-head=')) {
      opts.diffHead = a.slice('--diff-head='.length);
    } else if (a === '--sbom-out' && argv[i + 1]) {
      opts.sbomOut = argv[++i];
    } else if (a.startsWith('--sbom-out=')) {
      opts.sbomOut = a.slice('--sbom-out='.length);
    } else if (a === '--report-out' && argv[i + 1]) {
      opts.reportOut = argv[++i];
    } else if (a.startsWith('--report-out=')) {
      opts.reportOut = a.slice('--report-out='.length);
    } else if (a === '--json-out' && argv[i + 1]) {
      opts.reportOut = argv[++i];
    } else if (a.startsWith('--json-out=')) {
      opts.reportOut = a.slice('--json-out='.length);
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: node infra/license-firewall.mjs [--root <dir>] [--repo-name <name>] [--strict-manifests] [--secret-scan] [--adr031|--no-adr031] [--diff-base <ref>] [--diff-head <ref>] [--sbom-out <file>] [--report-out <file>] [--json]',
      );
      process.exit(0);
    }
  }
  return opts;
}

function printReport(report) {
  console.log('========================================================================');
  console.log(' QUANT-OS LICENSE, EE-PATH, SECRET & ADR-031 FIREWALL');
  console.log(` Repo: ${report.repoName} | Root: ${report.rootDir}`);
  console.log('========================================================================');
  console.log(
    ` Upstreams: ${report.upstreamsChecked} | package.json: ${report.packagesChecked} | Lockfiles: ${report.lockfilesChecked} | Go/Cargo: ${report.goModulesChecked + report.cargoDepsChecked} | Images: ${report.composeImagesChecked + report.dockerfileImagesChecked}`,
  );
  console.log(
    ` ADR-031 Guard: ${report.adr031Enforced ? 'ON' : 'off'} | Diff Secret Scan: ${report.secretScanEnforced ? `ON (${report.diffLinesScanned} lines)` : 'off'} | SBOM Components: ${report.sbom.components.length}`,
  );
  console.log('------------------------------------------------------------------------');
  if (report.ok) {
    console.log('[PASS] 0 firewall violations.');
  } else {
    console.error(`[FAIL-CLOSED] ${report.violationCount} firewall violation(s):`);
    for (const v of report.violations) {
      console.error(`  - [${v.type}] ${v.subject}`);
      console.error(`    Reason: ${v.message}`);
      console.error(`    File:   ${v.file}`);
    }
  }
  console.log('========================================================================');
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const report = auditRepo(opts.root, {
      repoName: opts.repoName || undefined,
      strictManifests: opts.strictManifests,
      secretScan: opts.secretScan,
      adr031: opts.adr031,
      diffBase: opts.diffBase,
      diffHead: opts.diffHead,
    });

    if (opts.sbomOut) {
      const sbomPath = path.resolve(opts.sbomOut);
      fs.mkdirSync(path.dirname(sbomPath), { recursive: true });
      fs.writeFileSync(sbomPath, JSON.stringify(report.sbom, null, 2));
    }

    if (opts.reportOut) {
      const reportPath = path.resolve(opts.reportOut);
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(
        reportPath,
        `${JSON.stringify(buildFirewallReport(report), null, 2)}\n`,
      );
    }

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printReport(report);
    }
    process.exit(report.ok ? 0 : 1);
  } catch (err) {
    console.error(`[FAIL-CLOSED] Firewall error: ${err.message}`);
    process.exit(1);
  }
}

export { ALLOWED_LICENSES, BANNED_LICENSE_PATTERNS, evaluateSpdxExpression };
