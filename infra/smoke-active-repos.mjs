#!/usr/bin/env node
/**
 * QuantOS v3.0 — Active 7 Standalone Repos Smoke Validator
 *
 * Replaces the legacy 10-repo/12-service script (which imported archived repos
 * `quant-cloud`, `quant-pim`, `quant-drive`, `quant-chat`, `quant-social` and
 * legacy `quant-studio`).
 *
 * Validates the REAL 7 active standalone repositories per ADR-031 & WORK_QUEUE:
 *   1. quant-platform  (shared spine: quant-pay, quant-router, quant-backbone, core-sdk)
 *   2. quant-mail      (QuantMail + QuantID OIDC)
 *   3. quant-ai        (Quanti AI / Quanty)
 *   4. quant-zing      (QuantZing social app)
 *   5. quantgit        (QuantGit — local `quantgit` or `quantgit-src`)
 *   6. quant-dev       (QuantDev dispatcher + pr-agent)
 *   7. quant-cooks     (QuantCooks — remote `quantrinitylab/quant-cooks`; skipped gracefully if not cloned locally)
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { auditRepo } from './license-firewall.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLATFORM_REPO_DIR = path.resolve(__dirname, '..');

export const ACTIVE_REPOS = [
  {
    name: 'quant-platform',
    dirs: ['quant-platform'],
    kind: 'spine',
  },
  {
    name: 'quant-mail',
    dirs: ['quant-mail'],
    kind: 'node-ts-service',
    requiredFiles: ['package.json', 'REPO_MANIFEST.json', 'src/server.ts', 'tsconfig.json'],
    distServer: 'dist/src/server.js',
    serverExport: 'createQuantMailServer',
  },
  {
    name: 'quant-ai',
    dirs: ['quant-ai'],
    kind: 'node-ts-service',
    requiredFiles: ['package.json', 'REPO_MANIFEST.json', 'src/server.ts', 'tsconfig.json'],
    distServer: 'dist/src/server.js',
    serverExport: 'createQuantAiServer',
  },
  {
    name: 'quant-zing',
    dirs: ['quant-zing'],
    kind: 'expo-node-hybrid',
    requiredFiles: [
      'package.json',
      'REPO_MANIFEST.json',
      'scripts/quantzing-pds.mjs',
      'scripts/quantzing-store.mjs',
      'scripts/serve-quantzing.mjs',
    ],
    syntaxCheckFiles: [
      'scripts/quantzing-pds.mjs',
      'scripts/quantzing-store.mjs',
      'scripts/serve-quantzing.mjs',
      'scripts/quantzing-admin.mjs',
      'scripts/quantzing-quanty.mjs',
    ],
  },
  {
    name: 'quantgit',
    dirs: ['quantgit', 'quantgit-src'],
    kind: 'go-node',
    requiredFiles: ['go.mod', 'main.go', 'package.json'],
  },
  {
    name: 'quant-dev',
    dirs: ['quant-dev'],
    kind: 'node-ts-service',
    requiredFiles: ['package.json', 'REPO_MANIFEST.json', 'src/server.ts', 'tsconfig.json'],
    distServer: 'dist/src/server.js',
    serverExport: 'createQuantDevServer',
  },
  {
    name: 'quant-cooks',
    dirs: ['quant-cooks'],
    kind: 'rust-node',
    requiredFiles: ['Cargo.toml', 'REPO_MANIFEST.json'],
  },
];

export function resolveWorkspaceRoot(explicitRoot) {
  if (explicitRoot) {
    return path.resolve(explicitRoot);
  }
  if (process.env.QUANT_OS_ROOT) {
    return path.resolve(process.env.QUANT_OS_ROOT);
  }
  const parent = path.resolve(PLATFORM_REPO_DIR, '..');
  // When running inside a git worktree under `<quant-os>/wt/<name>`, resolve `<quant-os>`.
  if (path.basename(parent).toLowerCase() === 'wt') {
    return path.resolve(parent, '..');
  }
  return parent;
}

async function jsonReq(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body };
}

async function smokeQuantPlatform(repoDir, requireHttp) {
  const requiredFiles = [
    'package.json',
    'REPO_MANIFEST.json',
    'NOTICES.txt',
    'Dockerfile',
    'db/001_init.sql',
    'packages/core-sdk/package.json',
    'packages/core-sdk/src/index.ts',
    'services/quant-pay/package.json',
    'services/quant-pay/src/server.ts',
    'services/quant-router/package.json',
    'services/quant-router/src/server.ts',
    'services/quant-backbone/package.json',
    'services/quant-backbone/src/server.ts',
  ];

  for (const rel of requiredFiles) {
    const full = path.join(repoDir, rel);
    assert.ok(fs.existsSync(full), `quant-platform missing required file: ${rel}`);
  }

  const fw = auditRepo(repoDir, {
    repoName: 'quant-platform',
    strictManifests: true,
    adr031: true,
  });
  assert.equal(
    fw.ok,
    true,
    `quant-platform firewall/ADR-031 failed: ${JSON.stringify(fw.violations, null, 2)}`,
  );

  const payDist = path.join(repoDir, 'services/quant-pay/dist/src/server.js');
  const routerDist = path.join(repoDir, 'services/quant-router/dist/src/server.js');
  const backboneDist = path.join(repoDir, 'services/quant-backbone/dist/src/server.js');
  const hasCompiledSpine =
    fs.existsSync(payDist) && fs.existsSync(routerDist) && fs.existsSync(backboneDist);

  if (!hasCompiledSpine) {
    if (requireHttp) {
      throw new Error(
        'quant-platform compiled dist/ not found and --require-platform-http was specified',
      );
    }
    return {
      repo: 'quant-platform',
      status: 'PASS',
      mode: 'source+manifest+adr031+firewall',
      detail: '3 spine services + core-sdk verified (dist/ unbuilt in worktree)',
    };
  }

  const { createQuantPayServer } = await import(pathToFileURL(payDist).href);
  const { createQuantRouterServer } = await import(pathToFileURL(routerDist).href);
  const { createQuantBackboneServer } = await import(pathToFileURL(backboneDist).href);

  const instances = [];
  try {
    const pay = createQuantPayServer();
    const { url: payUrl } = await pay.listen(0, '127.0.0.1');
    instances.push(pay);

    const router = createQuantRouterServer({
      transport: {
        async send(call) {
          return {
            status: 200,
            content: `[QuantRouter ${call.provider}/${call.accountId}]: ok`,
            finishReason: 'stop',
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          };
        },
      },
      quantVllmApiKey: 'quant-smoke-vllm-key',
    });
    const { url: routerUrl } = await router.listen(0, '127.0.0.1');
    instances.push(router);

    const backbone = createQuantBackboneServer();
    const { url: backboneUrl } = await backbone.listen(0, '127.0.0.1');
    instances.push(backbone);

    for (const [svc, baseUrl] of [
      ['quant-pay', payUrl],
      ['quant-router', routerUrl],
      ['quant-backbone', backboneUrl],
    ]) {
      const h = await jsonReq(`${baseUrl}/health`);
      assert.equal(h.status, 200, `${svc} /health failed`);
      const m = await jsonReq(`${baseUrl}/mcp`);
      assert.equal(m.status, 200, `${svc} /mcp failed`);
    }

    const topup = await jsonReq(`${payUrl}/v1/wallets/topup`, {
      method: 'POST',
      body: JSON.stringify({
        ownerId: 'smoke-user',
        amount: 200,
        bucket: 'PURCHASED',
        idempotencyKey: 'smoke-active-topup-1',
      }),
    });
    assert.equal(topup.status, 200);
    assert.equal(topup.body.balance.total, 200);

    const sqli = await jsonReq(`${backboneUrl}/v1/shield/inspect`, {
      method: 'POST',
      body: JSON.stringify({
        method: 'POST',
        path: '/v1/login',
        body: "admin' UNION SELECT password FROM users --",
      }),
    });
    assert.equal(sqli.status, 403);

    return {
      repo: 'quant-platform',
      status: 'PASS',
      mode: 'live-http+adr031+firewall',
      detail: '3 spine services booted (/health, /mcp, ledger, WAF 403)',
    };
  } finally {
    await Promise.all(instances.map((i) => i.close().catch(() => {})));
  }
}

async function smokeSiblingRepo(spec, repoDir) {
  for (const rel of spec.requiredFiles || []) {
    const full = path.join(repoDir, rel);
    assert.ok(fs.existsSync(full), `${spec.name} missing required file: ${rel}`);
  }

  for (const rel of spec.syntaxCheckFiles || []) {
    const full = path.join(repoDir, rel);
    if (!fs.existsSync(full)) continue;
    const chk = spawnSync(process.execPath, ['--check', full], {
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(
      chk.status,
      0,
      `${spec.name} syntax check failed on ${rel}: ${chk.stderr || chk.stdout}`,
    );
  }

  const fw = auditRepo(repoDir, {
    repoName: spec.name,
    strictManifests: false,
    adr031: false,
  });
  assert.equal(
    fw.ok,
    true,
    `${spec.name} license/EE firewall failed: ${JSON.stringify(fw.violations, null, 2)}`,
  );

  if (spec.distServer && spec.serverExport) {
    const distPath = path.join(repoDir, spec.distServer);
    if (fs.existsSync(distPath)) {
      const mod = await import(pathToFileURL(distPath).href);
      const factory = mod[spec.serverExport];
      if (typeof factory === 'function') {
        const srv = factory();
        try {
          const { url } = await srv.listen(0, '127.0.0.1');
          const h = await jsonReq(`${url}/health`);
          assert.equal(h.status, 200, `${spec.name} /health returned ${h.status}`);
          return {
            repo: spec.name,
            status: 'PASS',
            mode: 'live-http+firewall',
            detail: `${path.basename(repoDir)} booted /health 200`,
          };
        } finally {
          await srv.close().catch(() => {});
        }
      }
    }
  }

  const extras = [];
  if (spec.syntaxCheckFiles?.length) extras.push(`${spec.syntaxCheckFiles.length} scripts syntax-checked`);
  extras.push('firewall PASS');

  return {
    repo: spec.name,
    status: 'PASS',
    mode: 'source+manifest+firewall',
    detail: `${path.basename(repoDir)} (${extras.join(', ')})`,
  };
}

export async function runActiveReposSmoke(options = {}) {
  const startedAt = Date.now();
  const workspaceRoot = resolveWorkspaceRoot(options.root);
  const requirePlatformHttp = options.requirePlatformHttp ?? false;
  const requireAllLocal = options.requireAllLocal ?? false;

  console.log('========================================================================');
  console.log(' QUANT-OS — 7 ACTIVE STANDALONE REPOS SMOKE VALIDATOR');
  console.log(` Platform Root : ${PLATFORM_REPO_DIR}`);
  console.log(` Workspace Root: ${workspaceRoot}`);
  console.log('========================================================================');

  const results = [];
  let failures = 0;

  for (const spec of ACTIVE_REPOS) {
    try {
      if (spec.name === 'quant-platform') {
        const res = await smokeQuantPlatform(PLATFORM_REPO_DIR, requirePlatformHttp);
        results.push(res);
        console.log(`  [PASS]       ${res.repo.padEnd(16)} (${res.mode}) — ${res.detail}`);
        continue;
      }

      const foundDir = spec.dirs
        .map((d) => path.join(workspaceRoot, d))
        .find((p) => fs.existsSync(p) && fs.statSync(p).isDirectory());

      if (!foundDir) {
        if (requireAllLocal) {
          throw new Error(`Missing local checkout for active repo ${spec.name} (checked: ${spec.dirs.join(', ')})`);
        }
        const res = {
          repo: spec.name,
          status: 'SKIP-LOCAL',
          mode: 'not-present',
          detail: `not checked out under ${workspaceRoot} (remote: quantrinitylab/${spec.name})`,
        };
        results.push(res);
        console.log(`  [SKIP-LOCAL] ${res.repo.padEnd(16)} — ${res.detail}`);
        continue;
      }

      const res = await smokeSiblingRepo(spec, foundDir);
      results.push(res);
      console.log(`  [PASS]       ${res.repo.padEnd(16)} (${res.mode}) — ${res.detail}`);
    } catch (err) {
      failures += 1;
      const res = {
        repo: spec.name,
        status: 'FAIL',
        mode: 'error',
        detail: err?.message || String(err),
      };
      results.push(res);
      console.error(`  [FAIL]       ${res.repo.padEnd(16)} — ${res.detail}`);
    }
  }

  const passedCount = results.filter((r) => r.status === 'PASS').length;
  const skippedCount = results.filter((r) => r.status === 'SKIP-LOCAL').length;
  const elapsedMs = Date.now() - startedAt;

  console.log('------------------------------------------------------------------------');
  console.log(
    ` Summary: ${passedCount} passed | ${skippedCount} skipped-local | ${failures} failed (${elapsedMs}ms)`,
  );
  console.log('========================================================================');

  if (failures > 0) {
    throw new Error(`${failures} active repo smoke check(s) failed`);
  }

  return { ok: true, results, elapsedMs };
}

function parseArgs(argv) {
  const opts = {
    root: undefined,
    requirePlatformHttp: false,
    requireAllLocal: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--root' && argv[i + 1]) {
      opts.root = argv[++i];
    } else if (a.startsWith('--root=')) {
      opts.root = a.slice('--root='.length);
    } else if (a === '--require-platform-http') {
      opts.requirePlatformHttp = true;
    } else if (a === '--require-all-local') {
      opts.requireAllLocal = true;
    }
  }
  return opts;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  runActiveReposSmoke(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error('ACTIVE REPOS SMOKE FAILED:', err?.message || err);
    process.exit(1);
  });
}
