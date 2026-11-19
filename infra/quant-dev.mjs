#!/usr/bin/env node
/**
 * QuantOS v3.0 — Local Multi-Repo Developer CLI (`quant-dev`)
 *
 * Commands:
 *   status          Inspect all 11 QuantOS repos (wave, git status, domains, ports, code presence)
 *   check-licenses  Run the QuantOS Permissive License Firewall across all 11 repos
 *   ports           Audit port allocations & detect any collisions across all 11 REPO_MANIFEST.json files
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditWorkspace } from '../tools/license-firewall/check-licenses.mjs';

const CANONICAL_REPOS = [
  'quant-platform',
  'quant-cloud',
  'quant-mail',
  'quant-drive',
  'quant-pim',
  'quant-dev',
  'quant-workplace',
  'quant-ai',
  'quant-chat',
  'quant-studio',
  'quant-social',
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

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.go',
  '.rs',
  '.py',
  '.sql',
]);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '../..');

function runGit(repoDir, args) {
  const res = spawnSync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
    windowsHide: true,
  });
  return {
    ok: res.status === 0,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
  };
}

function inspectGitStatus(repoDir) {
  const inside = runGit(repoDir, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout !== 'true') {
    return { initialized: false, branch: '-', dirtyCount: 0, head: '-', label: 'no-git' };
  }

  const branchRes = runGit(repoDir, ['symbolic-ref', '--short', 'HEAD']);
  const branch = branchRes.ok && branchRes.stdout ? branchRes.stdout : 'detached';

  const headRes = runGit(repoDir, ['rev-parse', '--short', 'HEAD']);
  const head = headRes.ok && headRes.stdout ? headRes.stdout : 'unborn';

  const porcelain = runGit(repoDir, ['status', '--porcelain']);
  const dirtyLines = porcelain.stdout
    ? porcelain.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0)
    : [];

  const label =
    head === 'unborn'
      ? `${branch} (unborn, ${dirtyLines.length} untracked)`
      : dirtyLines.length === 0
        ? `${branch}@${head} clean`
        : `${branch}@${head} (${dirtyLines.length} dirty)`;

  return {
    initialized: true,
    branch,
    head,
    dirtyCount: dirtyLines.length,
    label,
  };
}

function countCodeFiles(repoDir) {
  let count = 0;
  function walk(dir) {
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
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (CODE_EXTENSIONS.has(ext)) {
          count += 1;
        }
      }
    }
  }
  walk(repoDir);
  return count;
}

function loadRepoRecords(rootDir) {
  const records = [];
  const errors = [];

  for (const repoName of CANONICAL_REPOS) {
    const repoDir = path.join(rootDir, repoName);
    const exists = fs.existsSync(repoDir) && fs.statSync(repoDir).isDirectory();
    if (!exists) {
      errors.push(`Missing canonical repo directory: ${repoDir}`);
      records.push({
        name: repoName,
        exists: false,
        wave: '?',
        domains: [],
        ports: {},
        databases: [],
        git: { initialized: false, label: 'missing' },
        codeFiles: 0,
      });
      continue;
    }

    const manifestPath = path.join(repoDir, 'REPO_MANIFEST.json');
    let manifest = null;
    if (!fs.existsSync(manifestPath)) {
      errors.push(`Missing REPO_MANIFEST.json in ${repoName}`);
    } else {
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch (err) {
        errors.push(`Invalid JSON in ${manifestPath}: ${err.message}`);
      }
    }

    records.push({
      name: repoName,
      exists: true,
      wave: manifest?.wave ?? '?',
      role: manifest?.role ?? '',
      domains: Array.isArray(manifest?.domains) ? manifest.domains : [],
      ports: manifest?.ports && typeof manifest.ports === 'object' ? manifest.ports : {},
      databases: Array.isArray(manifest?.databases) ? manifest.databases : [],
      natsPrefix: manifest?.natsPrefix ?? '',
      mcpEndpoint: manifest?.mcpEndpoint ?? null,
      git: inspectGitStatus(repoDir),
      codeFiles: countCodeFiles(repoDir),
    });
  }

  return { records, errors };
}

function extractSpineHostPorts(composePath) {
  if (!fs.existsSync(composePath)) return [];
  const content = fs.readFileSync(composePath, 'utf8');
  const allocations = [];
  let currentService = 'spine';
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '');
    const svcMatch = /^  ([a-z0-9_-]+):\s*$/i.exec(line);
    if (svcMatch && svcMatch[1] && svcMatch[1] !== 'quant-spine') {
      currentService = svcMatch[1];
      continue;
    }
    // Match ports like: - "127.0.0.1:5432:5432" or - "127.0.0.1:${QUANT_NATS_PORT:-14222}:4222"
    const portMatch = /-\s*["']?(?:[0-9.]+:)?(?:\$\{[^}:]+:-(\d+)\}|(\d+)):(\d+)["']?/.exec(line);
    if (portMatch) {
      const hostPort = Number(portMatch[1] ?? portMatch[2]);
      if (Number.isInteger(hostPort)) {
        allocations.push({
          port: hostPort,
          repo: 'quant-spine (compose)',
          service: currentService,
        });
      }
    }
  }
  return allocations;
}

function cmdStatus(rootDir, asJson) {
  const { records, errors } = loadRepoRecords(rootDir);

  if (asJson) {
    console.log(JSON.stringify({ ok: errors.length === 0, rootDir, repos: records, errors }, null, 2));
    return errors.length === 0 ? 0 : 1;
  }

  console.log('');
  console.log('=============================================================================================================');
  console.log(` QUANT-OS v3.0 WORKSPACE STATUS  |  Root: ${rootDir}`);
  console.log('=============================================================================================================');
  console.log(
    `${'REPO'.padEnd(17)} ${'WAVE'.padEnd(5)} ${'CODE'.padEnd(10)} ${'PORTS'.padEnd(26)} ${'DOMAINS'.padEnd(28)} GIT`,
  );
  console.log('-'.repeat(109));

  for (const r of records) {
    const codeLabel = r.codeFiles > 0 ? `${r.codeFiles} files` : 'manifest';
    const portsStr = Object.entries(r.ports)
      .map(([k, v]) => `${k}:${v}`)
      .join(',');
    const domainsStr = r.domains.join(', ');
    console.log(
      `${r.name.padEnd(17)} ${String(r.wave).padEnd(5)} ${codeLabel.padEnd(10)} ${portsStr.slice(0, 25).padEnd(26)} ${domainsStr.slice(0, 27).padEnd(28)} ${r.git.label}`,
    );
  }

  console.log('-'.repeat(109));
  const withCode = records.filter((r) => r.codeFiles > 0).length;
  console.log(
    `Summary: ${records.filter((r) => r.exists).length}/${CANONICAL_REPOS.length} repos present | ${withCode} repos with active code | ${errors.length} errors`,
  );

  if (errors.length > 0) {
    console.error('\nErrors:');
    for (const e of errors) console.error(`  - ${e}`);
    return 1;
  }
  console.log('');
  return 0;
}

function cmdPorts(rootDir, asJson) {
  const { records, errors } = loadRepoRecords(rootDir);
  const allocations = [];

  for (const r of records) {
    for (const [service, port] of Object.entries(r.ports)) {
      const numeric = Number(port);
      if (!Number.isInteger(numeric) || numeric <= 0 || numeric > 65535) {
        errors.push(`Invalid port "${port}" for ${r.name}.${service}`);
        continue;
      }
      allocations.push({ port: numeric, repo: r.name, service, source: 'manifest' });
    }
  }

  // Also cross-check against local Spine Docker Compose host ports
  const composePath = path.join(__dirname, 'docker-compose.spine.yml');
  const spinePorts = extractSpineHostPorts(composePath).map((entry) => ({
    ...entry,
    source: 'spine',
  }));
  const allAllocations = [...allocations, ...spinePorts].sort((a, b) => a.port - b.port);

  const byPort = new Map();
  for (const alloc of allAllocations) {
    const list = byPort.get(alloc.port) ?? [];
    list.push(alloc);
    byPort.set(alloc.port, list);
  }

  const collisions = [];
  for (const [port, owners] of byPort.entries()) {
    if (owners.length > 1) {
      collisions.push({ port, owners });
    }
  }

  const ok = errors.length === 0 && collisions.length === 0;

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ok,
          rootDir,
          manifestPortCount: allocations.length,
          spinePortCount: spinePorts.length,
          collisions,
          allocations: allAllocations,
          errors,
        },
        null,
        2,
      ),
    );
    return ok ? 0 : 1;
  }

  console.log('');
  console.log('========================================================================');
  console.log(' QUANT-OS v3.0 PORT ALLOCATION & COLLISION AUDIT');
  console.log('========================================================================');
  console.log(`${'PORT'.padEnd(8)} ${'OWNER'.padEnd(24)} ${'SERVICE'.padEnd(20)} SOURCE`);
  console.log('-'.repeat(72));
  for (const a of allAllocations) {
    console.log(
      `${String(a.port).padEnd(8)} ${a.repo.padEnd(24)} ${a.service.padEnd(20)} ${a.source}`,
    );
  }
  console.log('-'.repeat(72));
  console.log(
    `Totals: ${allocations.length} repo manifest ports + ${spinePorts.length} spine host ports | ${collisions.length} collisions`,
  );

  if (collisions.length > 0) {
    console.error('\n[FAIL] Port collisions detected:');
    for (const c of collisions) {
      const ownersStr = c.owners.map((o) => `${o.repo}:${o.service}`).join(' <-> ');
      console.error(`  - Port ${c.port}: ${ownersStr}`);
    }
  } else if (errors.length > 0) {
    console.error('\n[FAIL] Manifest errors:');
    for (const e of errors) console.error(`  - ${e}`);
  } else {
    console.log('\n[PASS] Zero port collisions across all 11 repositories and local Spine.\n');
  }

  return ok ? 0 : 1;
}

function cmdCheckLicenses(rootDir, asJson) {
  if (asJson) {
    const report = auditWorkspace(rootDir, { strictManifests: true });
    console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }

  const firewallScript = path.resolve(__dirname, '../tools/license-firewall/check-licenses.mjs');
  const res = spawnSync(
    process.execPath,
    [firewallScript, '--root', rootDir, '--strict-manifests'],
    { stdio: 'inherit' },
  );
  return res.status ?? 1;
}

function printHelp() {
  console.log(`
QuantOS v3.0 Developer CLI (quant-dev.mjs)

Usage:
  node infra/quant-dev.mjs <command> [--root <dir>] [--json]

Commands:
  status          List all 11 repos with wave, git status, domains, ports, and code presence
  ports           Verify all allocated ports across 11 REPO_MANIFEST.json files & Spine compose
  check-licenses  Run the QuantOS Permissive License Firewall across all 11 repos
  help            Show this usage guide
`);
}

function main() {
  const argv = process.argv.slice(2);
  let command = 'help';
  let rootDir = DEFAULT_ROOT;
  let asJson = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root' && argv[i + 1]) {
      rootDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--root=')) {
      rootDir = path.resolve(arg.slice('--root='.length));
    } else if (arg === '--json') {
      asJson = true;
    } else if (arg === '--help' || arg === '-h') {
      command = 'help';
    } else if (!arg.startsWith('-')) {
      command = arg;
    }
  }

  switch (command) {
    case 'status':
      process.exit(cmdStatus(rootDir, asJson));
      break;
    case 'ports':
      process.exit(cmdPorts(rootDir, asJson));
      break;
    case 'check-licenses':
      process.exit(cmdCheckLicenses(rootDir, asJson));
      break;
    case 'help':
      printHelp();
      process.exit(0);
      break;
    default:
      console.error(`Unknown command: "${command}"`);
      printHelp();
      process.exit(1);
  }
}

main();
