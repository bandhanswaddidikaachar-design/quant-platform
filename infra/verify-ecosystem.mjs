#!/usr/bin/env node
/**
 * QuantOS — Cross-Ecosystem Master Verifier & Port-Collision Guard (K-QP-02)
 *
 * Zero-dependency Node 24 ESM. Scans every standalone Quantrinity repository
 * under the workspace parent directory (e.g. `C:\antigravity\quant-os\*`) and:
 *
 *   1. Validates REPO_MANIFEST.json presence + schema, LICENSE, NOTICES.txt and
 *      .github/workflows/ci.yml.
 *   2. Detects port collisions across every repo manifest `ports` field and
 *      names the exact colliding repos/keys.
 *   3. Runs the License / EE-path / ADR-031 firewall (`infra/license-firewall.mjs`)
 *      on each discovered repo.
 *   4. Optionally (`--run-tests`) runs `services/*\/tests/*.test.mjs` per repo via
 *      `node --test`, strictly one repo at a time (safe for low-RAM machines).
 *
 * Prints a CEO Health Scorecard: REPO | LICENSE | PORT | FIREWALL | TESTS | STATUS
 *
 * Usage:
 *   node infra/verify-ecosystem.mjs [--root <dir>] [--repos a,b] [--run-tests]
 *                                   [--test-timeout-ms <ms>] [--no-firewall] [--json]
 *
 * Exit code 1 when any repo FAILs or any port collision exists.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditRepo } from './license-firewall.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLATFORM_REPO_DIR = path.resolve(__dirname, '..');

/** Workspace folders that are never standalone product repos. */
export const SKIP_DIRS = new Set([
  '.brain',
  '.secrets',
  'backups',
  'wt',
  // legacy scratch folders (superseded by standalone repos)
  'quant-studio',
  'quant-wave',
  'quant-social',
]);

const LICENSE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'];
const NOTICES_FILES = ['NOTICES.txt'];
const CI_FILES = ['.github/workflows/ci.yml'];

export function resolveWorkspaceRoot(explicitRoot) {
  if (explicitRoot) return path.resolve(explicitRoot);
  if (process.env.QUANT_OS_ROOT) return path.resolve(process.env.QUANT_OS_ROOT);
  const parent = path.resolve(PLATFORM_REPO_DIR, '..');
  // Running inside `<quant-os>/wt/<name>` resolves `<quant-os>`.
  if (path.basename(parent).toLowerCase() === 'wt') return path.resolve(parent, '..');
  return parent;
}

/** Lists standalone repo directories (git checkout or REPO_MANIFEST.json present). */
export function discoverRepos(workspaceRoot, options = {}) {
  const skip = options.skipDirs ?? SKIP_DIRS;
  const only = options.only?.length ? new Set(options.only) : null;
  let entries;
  try {
    entries = fs.readdirSync(workspaceRoot, { withFileTypes: true });
  } catch (err) {
    throw new Error(`Cannot read workspace root ${workspaceRoot}: ${err.message}`);
  }
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((name) => !name.startsWith('.') && !skip.has(name))
    .filter((name) => !only || only.has(name))
    .filter((name) => {
      const dir = path.join(workspaceRoot, name);
      return fs.existsSync(path.join(dir, '.git')) || fs.existsSync(path.join(dir, 'REPO_MANIFEST.json'));
    })
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, dir: path.join(workspaceRoot, name) }));
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Validates a parsed REPO_MANIFEST.json against the QuantOS manifest schema.
 * Errors fail the repo; warnings are reported but do not fail it.
 *
 * Schema:
 *   name       string, required (legacy `repository: "owner/<name>"` accepted with warning)
 *   upstreams  array of { repo: string, license: string }, required (firewall input)
 *   ports      optional object { <key>: integer 1..65535 }
 *   domains    optional array of strings
 */
export function validateManifest(manifest, dirName) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(manifest)) {
    return { ok: false, errors: ['manifest root must be a JSON object'], warnings, ports: [] };
  }

  if (typeof manifest.name === 'string' && manifest.name.trim()) {
    if (dirName && manifest.name !== dirName) {
      warnings.push(`manifest name "${manifest.name}" differs from directory "${dirName}"`);
    }
  } else if (typeof manifest.repository === 'string' && manifest.repository.trim()) {
    warnings.push('manifest uses legacy "repository" field; add "name"');
  } else {
    errors.push('missing required string field "name"');
  }

  if (!Array.isArray(manifest.upstreams)) {
    errors.push('missing required array field "upstreams"');
  } else {
    manifest.upstreams.forEach((u, i) => {
      if (!isPlainObject(u) || typeof u.repo !== 'string' || !u.repo.trim()) {
        errors.push(`upstreams[${i}].repo must be a non-empty string`);
      } else if (typeof u.license !== 'string' || !u.license.trim()) {
        errors.push(`upstreams[${i}] (${u.repo}) is missing "license"`);
      }
    });
  }

  if (manifest.domains !== undefined) {
    if (!Array.isArray(manifest.domains) || manifest.domains.some((d) => typeof d !== 'string')) {
      errors.push('"domains" must be an array of strings');
    }
  }

  const ports = [];
  if (manifest.ports === undefined) {
    warnings.push('no "ports" field declared');
  } else if (!isPlainObject(manifest.ports)) {
    errors.push('"ports" must be an object of { key: port }');
  } else {
    for (const [key, value] of Object.entries(manifest.ports)) {
      if (!Number.isInteger(value) || value < 1 || value > 65535) {
        errors.push(`ports.${key} must be an integer 1..65535 (got ${JSON.stringify(value)})`);
      } else {
        ports.push({ key, port: value });
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings, ports };
}

/**
 * Detects port collisions.
 * @param {Array<{repo: string, ports: Array<{key: string, port: number}>}>} entries
 * @returns {Array<{port: number, owners: Array<{repo: string, key: string}>, repos: string[]}>}
 *   one entry per port claimed more than once (across repos or inside one repo).
 */
export function detectPortCollisions(entries) {
  const byPort = new Map();
  for (const { repo, ports } of entries) {
    for (const { key, port } of ports || []) {
      if (!byPort.has(port)) byPort.set(port, []);
      byPort.get(port).push({ repo, key });
    }
  }
  const collisions = [];
  for (const [port, owners] of byPort) {
    if (owners.length < 2) continue;
    collisions.push({ port, owners, repos: [...new Set(owners.map((o) => o.repo))] });
  }
  return collisions.sort((a, b) => a.port - b.port);
}

function firstExisting(dir, candidates) {
  return candidates.find((rel) => fs.existsSync(path.join(dir, rel))) ?? null;
}

export function detectLicense(repoDir) {
  const rel = firstExisting(repoDir, LICENSE_FILES);
  if (!rel) return null;
  let head = '';
  try {
    head = fs.readFileSync(path.join(repoDir, rel), 'utf8').slice(0, 2000);
  } catch {
    return 'UNREADABLE';
  }
  if (/GNU AFFERO GENERAL PUBLIC LICENSE|\bAGPL/i.test(head)) return 'AGPL';
  if (/GNU LESSER GENERAL PUBLIC LICENSE/i.test(head)) return 'LGPL';
  if (/GNU GENERAL PUBLIC LICENSE/i.test(head)) return 'GPL';
  if (/Business Source License/i.test(head)) return 'BSL';
  if (/Apache License,?\s*Version 2\.0/i.test(head)) return 'Apache-2.0';
  if (/\bMIT License\b|Permission is hereby granted, free of charge/i.test(head)) return 'MIT';
  if (/BSD/i.test(head)) return 'BSD';
  if (/\bISC\b/.test(head)) return 'ISC';
  return 'OTHER';
}

const PERMISSIVE_LICENSES = new Set(['MIT', 'Apache-2.0', 'BSD', 'ISC']);

export function discoverServiceTests(repoDir) {
  const servicesDir = path.join(repoDir, 'services');
  const files = [];
  let services;
  try {
    services = fs.readdirSync(servicesDir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const svc of services) {
    if (!svc.isDirectory()) continue;
    const testsDir = path.join(servicesDir, svc.name, 'tests');
    let tests;
    try {
      tests = fs.readdirSync(testsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const t of tests) {
      if (t.isFile() && t.name.endsWith('.test.mjs')) {
        files.push(path.join('services', svc.name, 'tests', t.name));
      }
    }
  }
  return files.sort();
}

function runRepoTests(repoDir, testFiles, timeoutMs) {
  const started = Date.now();
  // A nested `node --test` inherits NODE_TEST_CONTEXT and would emit the
  // parent-runner wire protocol instead of TAP; strip it so output is parseable.
  const env = { ...process.env, NODE_ENV: 'test' };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', ...testFiles], {
    cwd: repoDir,
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    env,
  });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  const num = (label) => {
    const m = new RegExp(`^(?:#|ℹ) ${label} (\\d+)`, 'm').exec(out);
    return m ? Number(m[1]) : null;
  };
  const pass = num('pass');
  const fail = num('fail');
  const timedOut = r.error?.code === 'ETIMEDOUT';
  return {
    ok: !timedOut && r.status === 0,
    pass,
    fail,
    timedOut,
    exitCode: r.status,
    ms: Date.now() - started,
    tail: out.trim().split(/\r?\n/).slice(-15).join('\n'),
  };
}

export async function verifyEcosystem(options = {}) {
  const workspaceRoot = resolveWorkspaceRoot(options.root);
  const runTests = options.runTests ?? false;
  const runFirewall = options.firewall ?? true;
  const testTimeoutMs = options.testTimeoutMs ?? 180_000;
  const log = options.log ?? (() => {});

  const repos = discoverRepos(workspaceRoot, { only: options.only, skipDirs: options.skipDirs });
  const results = [];

  for (const { name, dir } of repos) {
    log(`  scanning ${name} ...`);
    const res = {
      repo: name,
      dir,
      issues: [],
      warnings: [],
      license: null,
      noticesPresent: false,
      ciPresent: false,
      manifest: { present: false, ok: false },
      ports: [],
      firewall: { status: 'SKIP', violations: [] },
      tests: { status: 'SKIP' },
    };

    // 1. Manifest
    const manifestPath = path.join(dir, 'REPO_MANIFEST.json');
    if (!fs.existsSync(manifestPath)) {
      res.issues.push('REPO_MANIFEST.json missing');
    } else {
      res.manifest.present = true;
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
      } catch (err) {
        res.issues.push(`REPO_MANIFEST.json parse error: ${err.message}`);
      }
      if (parsed !== undefined) {
        const v = validateManifest(parsed, name);
        res.manifest.ok = v.ok;
        res.ports = v.ports;
        res.issues.push(...v.errors.map((e) => `manifest: ${e}`));
        res.warnings.push(...v.warnings.map((w) => `manifest: ${w}`));
      }
    }

    // 2. LICENSE / NOTICES / CI
    res.license = detectLicense(dir);
    if (!res.license) res.issues.push('LICENSE missing');
    else if (!PERMISSIVE_LICENSES.has(res.license)) res.issues.push(`LICENSE is ${res.license} (not permissive)`);
    res.noticesPresent = Boolean(firstExisting(dir, NOTICES_FILES));
    if (!res.noticesPresent) res.issues.push('NOTICES.txt missing');
    res.ciPresent = Boolean(firstExisting(dir, CI_FILES));
    if (!res.ciPresent) res.issues.push('.github/workflows/ci.yml missing');

    // 3. License / EE / ADR-031 firewall
    if (runFirewall) {
      try {
        const fw = auditRepo(dir, {
          repoName: name,
          strictManifests: false,
          adr031: name === 'quant-platform',
        });
        res.firewall = {
          status: fw.ok ? 'PASS' : 'FAIL',
          violations: fw.violations.map((v) => `[${v.type}] ${v.subject}`),
        };
        if (!fw.ok) res.issues.push(`firewall: ${fw.violationCount} violation(s)`);
      } catch (err) {
        res.firewall = { status: 'ERROR', violations: [err.message] };
        res.issues.push(`firewall error: ${err.message}`);
      }
    }

    // 4. Service tests (sequential, one repo at a time)
    if (runTests) {
      const files = discoverServiceTests(dir);
      if (files.length === 0) {
        res.tests = { status: 'NONE', files: 0 };
      } else {
        log(`    running ${files.length} test file(s) in ${name} ...`);
        const t = runRepoTests(dir, files, testTimeoutMs);
        res.tests = {
          status: t.timedOut ? 'TIMEOUT' : t.ok ? 'PASS' : 'FAIL',
          files: files.length,
          pass: t.pass,
          fail: t.fail,
          ms: t.ms,
          tail: t.ok ? undefined : t.tail,
        };
        if (!t.ok) res.issues.push(`tests: ${res.tests.status} (exit ${t.exitCode ?? 'n/a'})`);
      }
    }

    results.push(res);
  }

  // 5. Cross-repo port collisions
  const collisions = detectPortCollisions(results.map((r) => ({ repo: r.repo, ports: r.ports })));
  const collidingRepos = new Set();
  for (const c of collisions) {
    for (const o of c.owners) collidingRepos.add(o.repo);
  }
  for (const r of results) {
    const mine = collisions.filter((c) => c.owners.some((o) => o.repo === r.repo));
    r.portStatus = !r.manifest.present
      ? 'n/a'
      : r.ports.length === 0
        ? 'none'
        : mine.length
          ? `COLLIDE(${mine.length})`
          : `OK(${r.ports.length})`;
    for (const c of mine) {
      const others = c.owners
        .filter((o) => !(o.repo === r.repo))
        .map((o) => `${o.repo}.${o.key}`);
      const self = c.owners.filter((o) => o.repo === r.repo).map((o) => o.key).join('+');
      r.issues.push(`port ${c.port} (${self}) collides with ${others.length ? others.join(', ') : 'itself'}`);
    }
    r.status = r.issues.length ? 'FAIL' : r.warnings.length ? 'WARN' : 'PASS';
  }

  const summary = {
    total: results.length,
    pass: results.filter((r) => r.status === 'PASS').length,
    warn: results.filter((r) => r.status === 'WARN').length,
    fail: results.filter((r) => r.status === 'FAIL').length,
    collisions: collisions.length,
    collidingRepos: [...collidingRepos].sort(),
  };

  return { ok: summary.fail === 0 && collisions.length === 0, workspaceRoot, results, collisions, summary };
}

function testsCell(t) {
  if (t.status === 'SKIP' || t.status === 'NONE') return t.status === 'NONE' ? 'none' : 'skip';
  const counts = t.pass !== null && t.pass !== undefined ? ` ${t.pass}/${(t.pass ?? 0) + (t.fail ?? 0)}` : '';
  return `${t.status}${counts}`;
}

export function formatScorecard(report) {
  const header = ['REPO', 'LICENSE', 'PORT', 'FIREWALL', 'TESTS', 'STATUS'];
  const rows = report.results.map((r) => [
    r.repo,
    r.license ?? 'MISSING',
    r.portStatus,
    r.firewall.status,
    testsCell(r.tests),
    r.status,
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => String(row[i]).length)));
  const line = (cells) => `| ${cells.map((c, i) => String(c).padEnd(widths[i])).join(' | ')} |`;
  const sep = `|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`;

  const out = [];
  out.push('========================================================================');
  out.push(' QUANTRINITY CEO HEALTH SCORECARD — Cross-Ecosystem Master Verifier');
  out.push(` Workspace: ${report.workspaceRoot}`);
  out.push('========================================================================');
  out.push(line(header));
  out.push(sep);
  for (const row of rows) out.push(line(row));
  out.push('');

  out.push('PORT COLLISIONS:');
  if (report.collisions.length === 0) {
    out.push('  none');
  } else {
    for (const c of report.collisions) {
      out.push(`  port ${c.port}: ${c.owners.map((o) => `${o.repo}.${o.key}`).join(' <-> ')}`);
    }
  }
  out.push('');

  out.push('ISSUES:');
  const withNotes = report.results.filter((r) => r.issues.length || r.warnings.length);
  if (withNotes.length === 0) out.push('  none');
  for (const r of withNotes) {
    out.push(`  ${r.repo}:`);
    for (const i of r.issues) out.push(`    - FAIL: ${i}`);
    for (const fv of r.firewall.violations.slice(0, 10)) out.push(`        ${fv}`);
    if (r.firewall.violations.length > 10) out.push(`        ... ${r.firewall.violations.length - 10} more`);
    for (const w of r.warnings) out.push(`    - warn: ${w}`);
  }
  out.push('------------------------------------------------------------------------');
  const s = report.summary;
  out.push(
    ` Summary: ${s.total} repos | ${s.pass} PASS | ${s.warn} WARN | ${s.fail} FAIL | ${s.collisions} port collision(s)`,
  );
  out.push('========================================================================');
  return out.join('\n');
}

function parseArgs(argv) {
  const opts = { root: undefined, only: [], runTests: false, firewall: true, json: false, testTimeoutMs: 180_000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--root' && argv[i + 1]) opts.root = argv[++i];
    else if (a.startsWith('--root=')) opts.root = a.slice(7);
    else if (a === '--repos' && argv[i + 1]) opts.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a.startsWith('--repos=')) opts.only = a.slice(8).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--run-tests') opts.runTests = true;
    else if (a === '--no-firewall') opts.firewall = false;
    else if (a === '--json') opts.json = true;
    else if (a === '--test-timeout-ms' && argv[i + 1]) opts.testTimeoutMs = Number(argv[++i]);
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: node infra/verify-ecosystem.mjs [--root <dir>] [--repos a,b] [--run-tests] [--test-timeout-ms <ms>] [--no-firewall] [--json]',
      );
      process.exit(0);
    }
  }
  return opts;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const opts = parseArgs(process.argv.slice(2));
  verifyEcosystem({ ...opts, log: opts.json ? () => {} : (m) => console.error(m) })
    .then((report) => {
      if (opts.json) console.log(JSON.stringify(report, null, 2));
      else console.log(formatScorecard(report));
      process.exit(report.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error(`[FAIL-CLOSED] verify-ecosystem error: ${err?.message || err}`);
      process.exit(1);
    });
}
