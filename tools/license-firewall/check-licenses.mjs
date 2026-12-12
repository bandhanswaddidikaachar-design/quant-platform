#!/usr/bin/env node
/**
 * QuantOS v3.0 — Strict Permissive License Firewall
 *
 * Scans all 11 QuantOS repositories (or a single repo in CI) across:
 *   1. REPO_MANIFEST.json (`upstreams[]` repos & SPDX licenses)
 *   2. package.json files (`license` + dependency package names)
 *   3. docker-compose*.yml / *.yaml files (`image:` container references)
 *
 * FAILS CLOSED (exit code 1) on:
 *   - Any banned license (AGPL, GPL, SSPL, RSAL, BSL, BUSL, UNLICENSED, missing)
 *   - Any license not on the QuantOS Permissive Allowlist
 *   - Any explicitly banned upstream project or container image
 *   - Parse errors or empty scan targets
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_LICENSES = new Set([
  'MIT',
  'APACHE-2.0',
  'BSD-2-CLAUSE',
  'BSD-3-CLAUSE',
  'CC0-1.0',
  'ISC',
  'OFL-1.1',
  'MPL-2.0',
  'LGPL-2.1',
  'LGPL-2.1-ONLY',
  'LGPL-2.1-OR-LATER',
  'LGPL-3.0',
  'LGPL-3.0-ONLY',
  'LGPL-3.0-OR-LATER',
]);

export const BANNED_LICENSE_PATTERNS = [
  /^AGPL(?:-|$)/i,
  /^GPL(?:-|$)/i,
  /^SSPL(?:-|$)/i,
  /^RSAL(?:-|$)/i,
  /^BSL(?:-|$)/i,
  /^BUSL(?:-|$)/i,
  /^UNLICENSED$/i,
  /^ELASTIC-2\.0$/i,
  /^CPAL(?:-|$)/i,
  /^EUPL(?:-|$)/i,
  /^PROPRIETARY$/i,
  /^SEE\s+LICENSE/i,
  /^NOASSERTION$/i,
  /^NONE$/i,
  /^LOBE(?:HUB)?[-_\s]?COMMUNITY/i,
  /^DEEPSEEK[-_\s]?LICENSE/i,
];

/**
 * Canonical banned upstream projects / products (ZERO exceptions).
 */
export const BANNED_PROJECTS = [
  { id: 'stalwart', match: /(^|[/._-])stalwart(labs)?($|[/._-])/i },
  { id: 'minio', match: /(^|[/@._-])minio($|[/._-])/i },
  { id: 'grafana', match: /(^|[/@._-])grafana($|[/._-])/i },
  { id: 'lago', match: /(^|[/@._-])(get)?lago($|[/._-])/i },
  { id: 'new-api', match: /(^|[/@._-])new-api($|[/._-])/i },
  { id: 'pixelfed', match: /(^|[/@._-])pixelfed($|[/._-])/i },
  { id: 'peertube', match: /(^|[/@._-])peertube($|[/._-])/i },
  { id: 'mediacms', match: /(^|[/@._-])mediacms($|[/._-])/i },
  { id: 'nextcloud', match: /(^|[/@._-])nextcloud($|[/._-])/i },
  { id: 'forgejo', match: /(^|[/@._-])forgejo($|[/._-])/i },
  { id: 'zitadel', match: /(^|[/@._-])zitadel($|[/._-])/i },
  { id: 'cal.com', match: /(^|[/@._-])(cal\.com|calcom)($|[/._-])/i },
  { id: 'revive', match: /(^|[/@._-])revive(-adserver)?($|[/._-])/i },
  { id: 'typesense', match: /(^|[/@._-])typesense($|[/._-])/i },
  { id: 'searxng', match: /(^|[/@._-])searxng($|[/._-])/i },
  { id: 'comfyui', match: /(^|[/@._-])comfyui($|[/._-])/i },
  { id: 'synapse', match: /(^|[/])(matrix-org\/synapse|element-hq\/synapse|synapse)($|[:/])/i },
  { id: 'radicale', match: /(^|[/@._-])radicale($|[/._-])/i },
  { id: 'baikal', match: /(^|[/@._-])baikal($|[/._-])/i },
  { id: 'roundcube', match: /(^|[/@._-])roundcube($|[/._-])/i },
  { id: 'etebase', match: /(^|[/@._-])etebase($|[/._-])/i },
  { id: 'artcraft-services', match: /artcraft-services/i },
  { id: 'hashicorp/vault', match: /(^|[/])hashicorp\/vault($|[:/])/i },
  { id: 'blender', match: /(^|[/@._-])blender($|[/._-])/i },
  { id: 'loops', match: /(^|[/])(pixelfed\/loops|loops)($|[:/])/i },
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

/**
 * Check whether a repo slug, package name, or Docker image matches a banned project.
 */
export function checkBannedProject(identifier, options = {}) {
  if (typeof identifier !== 'string' || identifier.trim().length === 0) {
    return null;
  }

  const trimmed = identifier.trim();
  const [imageWithoutTag, tag = ''] = options.isDockerImage
    ? splitDockerImage(trimmed)
    : [trimmed, ''];

  for (const rule of BANNED_PROJECTS) {
    if (rule.match.test(imageWithoutTag)) {
      return rule.id;
    }
  }

  // Redis >= 7.4 is RSALv2/SSPL dual-licensed and banned; use Valkey (BSD-3-Clause).
  if (options.isDockerImage) {
    const repoPart = imageWithoutTag.replace(/^docker\.io\/(library\/)?/i, '');
    if (/^(bitnami\/)?redis$/i.test(repoPart)) {
      const verMatch = /^(\d+)\.(\d+)/.exec(tag);
      const major = verMatch ? Number(verMatch[1]) : null;
      const minor = verMatch ? Number(verMatch[2]) : null;
      const isBannedTag =
        tag === '' ||
        /^latest$/i.test(tag) ||
        /^8(\.|$|-)/.test(tag) ||
        (major !== null && (major > 7 || (major === 7 && minor !== null && minor >= 4)));
      if (isBannedTag) {
        return 'redis>=7.4 (use valkey)';
      }
    }
  }

  return null;
}

function splitDockerImage(imageRef) {
  const withoutDigest = imageRef.split('@')[0] ?? imageRef;
  const lastSlash = withoutDigest.lastIndexOf('/');
  const lastColon = withoutDigest.lastIndexOf(':');
  if (lastColon > lastSlash) {
    return [withoutDigest.slice(0, lastColon), withoutDigest.slice(lastColon + 1)];
  }
  return [withoutDigest, ''];
}

function tokenizeSpdx(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push(ch);
      i += 1;
      continue;
    }
    let start = i;
    while (i < expr.length && !/[\s()]/.test(expr[i])) {
      i += 1;
    }
    tokens.push(expr.slice(start, i));
  }
  return tokens;
}

function evaluateSingleLicense(rawAtom) {
  const atom = rawAtom.trim();
  if (!atom) {
    return { allowed: false, banned: true, reason: 'Empty license identifier' };
  }

  for (const pattern of BANNED_LICENSE_PATTERNS) {
    if (pattern.test(atom)) {
      return {
        allowed: false,
        banned: true,
        reason: `License "${atom}" is hard-banned by QuantOS License Firewall`,
      };
    }
  }

  const upper = atom.toUpperCase();
  if (ALLOWED_LICENSES.has(upper)) {
    return { allowed: true, banned: false, reason: `Allowed (${upper})` };
  }

  return {
    allowed: false,
    banned: false,
    reason: `License "${atom}" is NOT on the QuantOS Permissive Allowlist`,
  };
}

/**
 * Evaluate a single or compound SPDX license expression (supports `OR`, `AND`,
 * `WITH`, and parentheses). Fails closed on missing, malformed, banned, or unknown licenses.
 */
export function evaluateSpdxExpression(rawLicense) {
  if (rawLicense === null || rawLicense === undefined) {
    return { allowed: false, banned: true, reason: 'Missing license field (fail-closed)' };
  }

  // Handle legacy npm object `{ type: "MIT" }` or array `[{ type: "MIT" }]`
  let expr = '';
  if (typeof rawLicense === 'string') {
    expr = rawLicense.trim();
  } else if (typeof rawLicense === 'object' && !Array.isArray(rawLicense) && rawLicense.type) {
    expr = String(rawLicense.type).trim();
  } else if (Array.isArray(rawLicense) && rawLicense.length > 0) {
    expr = rawLicense
      .map((item) => (typeof item === 'string' ? item : item?.type ?? ''))
      .filter(Boolean)
      .join(' OR ');
  }

  if (!expr) {
    return { allowed: false, banned: true, reason: 'Empty license field (fail-closed)' };
  }

  // Check whole-string banned patterns like "SEE LICENSE IN ..."
  for (const pattern of BANNED_LICENSE_PATTERNS) {
    if (pattern.test(expr)) {
      return {
        allowed: false,
        banned: true,
        reason: `License "${expr}" is hard-banned by QuantOS License Firewall`,
      };
    }
  }

  const tokens = tokenizeSpdx(expr);
  let pos = 0;

  function parseOr() {
    let left = parseAnd();
    while (pos < tokens.length && tokens[pos].toUpperCase() === 'OR') {
      pos += 1;
      const right = parseAnd();
      left = {
        allowed: left.allowed || right.allowed,
        banned: left.banned && right.banned,
        reason: left.allowed
          ? left.reason
          : right.allowed
            ? right.reason
            : `${left.reason}; ${right.reason}`,
      };
    }
    return left;
  }

  function parseAnd() {
    let left = parsePrimary();
    while (pos < tokens.length && tokens[pos].toUpperCase() === 'AND') {
      pos += 1;
      const right = parsePrimary();
      left = {
        allowed: left.allowed && right.allowed,
        banned: left.banned || right.banned,
        reason: !left.allowed ? left.reason : !right.allowed ? right.reason : left.reason,
      };
    }
    return left;
  }

  function parsePrimary() {
    if (pos >= tokens.length) {
      return { allowed: false, banned: false, reason: `Malformed SPDX expression "${expr}"` };
    }
    if (tokens[pos] === '(') {
      pos += 1;
      const inner = parseOr();
      if (tokens[pos] !== ')') {
        return { allowed: false, banned: false, reason: `Unclosed parenthesis in "${expr}"` };
      }
      pos += 1;
      return inner;
    }

    const base = tokens[pos];
    pos += 1;

    // Optional `WITH <exception>` clause (e.g. Apache-2.0 WITH LLVM-exception)
    if (pos < tokens.length && tokens[pos].toUpperCase() === 'WITH') {
      pos += 1;
      if (pos >= tokens.length) {
        return { allowed: false, banned: false, reason: `Incomplete WITH clause in "${expr}"` };
      }
      pos += 1;
    }

    return evaluateSingleLicense(base);
  }

  const result = parseOr();
  if (pos < tokens.length) {
    return {
      allowed: false,
      banned: false,
      reason: `Unexpected trailing token "${tokens[pos]}" in SPDX expression "${expr}"`,
    };
  }
  return result;
}

function walkFiles(dir, onFile) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, onFile);
    } else if (entry.isFile()) {
      onFile(fullPath, entry.name);
    }
  }
}

function discoverRepos(rootDir) {
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw new Error(`Scan root directory does not exist: ${rootDir}`);
  }

  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  const quantDirs = entries
    .filter((e) => e.isDirectory() && e.name.startsWith('quant-'))
    .map((e) => ({ name: e.name, dir: path.join(rootDir, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (quantDirs.length > 0) {
    return quantDirs;
  }

  // Single-repo mode (e.g. GitHub Actions checkout of one repo)
  const hasRootManifest = fs.existsSync(path.join(rootDir, 'REPO_MANIFEST.json'));
  const hasRootPkg = fs.existsSync(path.join(rootDir, 'package.json'));
  if (hasRootManifest || hasRootPkg) {
    return [{ name: path.basename(rootDir), dir: rootDir }];
  }

  // Synthetic test workspace mode (any child directories containing manifests or packages)
  const childDirs = entries
    .filter((e) => e.isDirectory() && !IGNORED_DIRS.has(e.name) && !e.name.startsWith('.'))
    .map((e) => ({ name: e.name, dir: path.join(rootDir, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (childDirs.length > 0) {
    return childDirs;
  }

  return [{ name: path.basename(rootDir), dir: rootDir }];
}

function extractComposeImages(content) {
  const images = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    // Strip YAML line comments safely
    const withoutComment = rawLine.replace(/#.*$/, '');
    const match = /^\s*image\s*:\s*['"]?([^'"\s]+)['"]?\s*$/i.exec(withoutComment);
    if (match && match[1]) {
      images.push({ image: match[1], line: i + 1 });
    }
  }
  return images;
}

/**
 * Audit a workspace or single repository and return a structured pass/fail report.
 */
export function auditWorkspace(rootDir, options = {}) {
  const strictManifests = options.strictManifests ?? false;
  const resolvedRoot = path.resolve(rootDir);
  const repos = discoverRepos(resolvedRoot);

  const violations = [];
  const repoSummaries = [];
  let totalUpstreams = 0;
  let totalPackages = 0;
  let totalComposeImages = 0;

  for (const repo of repos) {
    const summary = {
      name: repo.name,
      dir: repo.dir,
      hasManifest: false,
      upstreamsChecked: 0,
      packagesChecked: 0,
      composeImagesChecked: 0,
      violations: [],
    };

    const recordViolation = (v) => {
      const full = { repo: repo.name, ...v };
      violations.push(full);
      summary.violations.push(full);
    };

    // 1. Audit REPO_MANIFEST.json
    const manifestPath = path.join(repo.dir, 'REPO_MANIFEST.json');
    if (fs.existsSync(manifestPath)) {
      summary.hasManifest = true;
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (!Array.isArray(manifest.upstreams)) {
          recordViolation({
            file: manifestPath,
            type: 'INVALID_MANIFEST',
            subject: repo.name,
            message: 'REPO_MANIFEST.json is missing an upstreams array',
          });
        } else {
          for (const upstream of manifest.upstreams) {
            summary.upstreamsChecked += 1;
            totalUpstreams += 1;

            const bannedProject = checkBannedProject(upstream?.repo ?? '');
            if (bannedProject) {
              recordViolation({
                file: manifestPath,
                type: 'BANNED_PROJECT',
                subject: upstream.repo,
                message: `Upstream "${upstream.repo}" matches banned project "${bannedProject}"`,
              });
            }

            const licCheck = evaluateSpdxExpression(upstream?.license);
            if (!licCheck.allowed) {
              recordViolation({
                file: manifestPath,
                type: licCheck.banned ? 'BANNED_LICENSE' : 'DISALLOWED_LICENSE',
                subject: `${upstream?.repo ?? '(unknown)'} (${upstream?.license ?? 'MISSING'})`,
                message: licCheck.reason,
              });
            }
          }
        }
      } catch (err) {
        recordViolation({
          file: manifestPath,
          type: 'PARSE_ERROR',
          subject: 'REPO_MANIFEST.json',
          message: `Failed to parse REPO_MANIFEST.json: ${err.message}`,
        });
      }
    } else if (strictManifests) {
      recordViolation({
        file: manifestPath,
        type: 'MISSING_MANIFEST',
        subject: repo.name,
        message: 'Missing required REPO_MANIFEST.json',
      });
    }

    // 2. Audit all package.json and docker-compose*.yml files inside the repo
    walkFiles(repo.dir, (filePath, fileName) => {
      if (fileName === 'package.json') {
        summary.packagesChecked += 1;
        totalPackages += 1;

        try {
          const pkg = JSON.parse(fs.readFileSync(filePath, 'utf8'));
          const pkgLabel = pkg.name ?? path.relative(repo.dir, filePath);
          const rawPkgLicense = pkg.license ?? pkg.licenses;
          const isFirstPartyPrivate =
            pkg.private === true &&
            typeof pkg.name === 'string' &&
            /^(@quant\/|@quant-os\/|quant-)/i.test(pkg.name);

          // First-party private QuantOS workspace packages may omit `license`
          // (they are internal QuantOS code, not third-party OSS). If they DO
          // declare a license (e.g. UNLICENSED, AGPL-3.0), it is still strictly checked!
          if (rawPkgLicense !== undefined || !isFirstPartyPrivate) {
            const licCheck = evaluateSpdxExpression(rawPkgLicense);
            if (!licCheck.allowed) {
              recordViolation({
                file: filePath,
                type: licCheck.banned ? 'BANNED_LICENSE' : 'DISALLOWED_LICENSE',
                subject: `${pkgLabel} (${pkg.license ?? 'MISSING'})`,
                message: licCheck.reason,
              });
            }
          }

          const depGroups = [
            pkg.dependencies,
            pkg.devDependencies,
            pkg.peerDependencies,
            pkg.optionalDependencies,
          ];
          for (const group of depGroups) {
            if (!group || typeof group !== 'object') continue;
            for (const depName of Object.keys(group)) {
              const bannedDep = checkBannedProject(depName);
              if (bannedDep) {
                recordViolation({
                  file: filePath,
                  type: 'BANNED_DEPENDENCY',
                  subject: depName,
                  message: `Dependency "${depName}" in ${pkgLabel} matches banned project "${bannedDep}"`,
                });
              }
            }
          }
        } catch (err) {
          recordViolation({
            file: filePath,
            type: 'PARSE_ERROR',
            subject: filePath,
            message: `Failed to parse package.json: ${err.message}`,
          });
        }
      } else if (/^docker-compose.*\.ya?ml$/i.test(fileName) || /^compose.*\.ya?ml$/i.test(fileName)) {
        try {
          const content = fs.readFileSync(filePath, 'utf8');
          const images = extractComposeImages(content);
          for (const entry of images) {
            summary.composeImagesChecked += 1;
            totalComposeImages += 1;

            const bannedImg = checkBannedProject(entry.image, { isDockerImage: true });
            if (bannedImg) {
              recordViolation({
                file: `${filePath}:${entry.line}`,
                type: 'BANNED_IMAGE',
                subject: entry.image,
                message: `Container image "${entry.image}" matches banned project "${bannedImg}"`,
              });
            }
          }
        } catch (err) {
          recordViolation({
            file: filePath,
            type: 'PARSE_ERROR',
            subject: filePath,
            message: `Failed to read compose file: ${err.message}`,
          });
        }
      }
    });

    repoSummaries.push(summary);
  }

  const totalArtifacts =
    repoSummaries.filter((r) => r.hasManifest).length + totalPackages + totalComposeImages;
  if (totalArtifacts === 0) {
    violations.push({
      repo: '(workspace)',
      file: resolvedRoot,
      type: 'EMPTY_SCAN',
      subject: resolvedRoot,
      message: 'No REPO_MANIFEST.json, package.json, or compose files found under scan root (fail-closed)',
    });
  }

  return {
    ok: violations.length === 0,
    rootDir: resolvedRoot,
    reposScanned: repoSummaries.length,
    totalUpstreams,
    totalPackages,
    totalComposeImages,
    repoSummaries,
    violations,
  };
}

function parseCliArgs(argv) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const defaultRoot = path.resolve(__dirname, '../../..');
  const parsed = {
    root: defaultRoot,
    json: false,
    strictManifests: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root' && argv[i + 1]) {
      parsed.root = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--root=')) {
      parsed.root = arg.slice('--root='.length);
    } else if (arg === '--json') {
      parsed.json = true;
    } else if (arg === '--strict-manifests') {
      parsed.strictManifests = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node check-licenses.mjs [--root <dir>] [--strict-manifests] [--json]',
      );
      process.exit(0);
    }
  }
  return parsed;
}

function printHumanReport(report) {
  console.log('');
  console.log('========================================================================');
  console.log(' QUANT-OS v3.0 LICENSE FIREWALL REPORT');
  console.log(` Root: ${report.rootDir}`);
  console.log('========================================================================');
  console.log(
    `${'REPO'.padEnd(18)} ${'MANIFEST'.padEnd(10)} ${'UPSTREAMS'.padEnd(11)} ${'PKGS'.padEnd(6)} ${'IMAGES'.padEnd(8)} STATUS`,
  );
  console.log('-'.repeat(72));

  for (const r of report.repoSummaries) {
    const status = r.violations.length === 0 ? 'PASS' : `FAIL (${r.violations.length})`;
    console.log(
      `${r.name.padEnd(18)} ${(r.hasManifest ? 'yes' : 'no').padEnd(10)} ${String(r.upstreamsChecked).padEnd(11)} ${String(r.packagesChecked).padEnd(6)} ${String(r.composeImagesChecked).padEnd(8)} ${status}`,
    );
  }

  console.log('-'.repeat(72));
  console.log(
    `Totals: ${report.reposScanned} repos | ${report.totalUpstreams} upstreams | ${report.totalPackages} package.json | ${report.totalComposeImages} compose images`,
  );

  if (report.violations.length > 0) {
    console.error('\n[FAIL-CLOSED] License Firewall detected violations:');
    for (const v of report.violations) {
      console.error(`  - [${v.type}] ${v.repo} :: ${v.subject}`);
      console.error(`    Reason: ${v.message}`);
      console.error(`    File:   ${v.file}`);
    }
    console.error('');
  } else {
    console.log('\n[PASS] 0 violations. All repositories comply with the QuantOS Permissive Allowlist.\n');
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const report = auditWorkspace(args.root, { strictManifests: args.strictManifests });
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printHumanReport(report);
    }
    process.exit(report.ok ? 0 : 1);
  } catch (err) {
    console.error(`[FAIL-CLOSED] License Firewall error: ${err.message}`);
    process.exit(1);
  }
}
