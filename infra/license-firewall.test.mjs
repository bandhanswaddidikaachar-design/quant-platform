import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  auditRepo,
  checkBannedProject,
  evaluateSpdxExpression,
  scanAdr031,
  scanEePathsAndImports,
  scanSecretsOnDiff,
} from './license-firewall.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLATFORM_ROOT = path.resolve(__dirname, '..');

function withTempDir(setupFn, testFn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-fw-v2-'));
  try {
    setupFn(dir);
    return testFn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('QuantOS License, EE-Path, Secret & ADR-031 Firewall (infra/license-firewall.mjs)', () => {
  it('passes cleanly on quant-platform with strictManifests, ADR-031, and secretScan enabled', () => {
    const report = auditRepo(PLATFORM_ROOT, {
      repoName: 'quant-platform',
      strictManifests: true,
      adr031: true,
      secretScan: true,
    });
    assert.equal(
      report.ok,
      true,
      `Expected 0 violations on quant-platform, got: ${JSON.stringify(report.violations, null, 2)}`,
    );
    assert.equal(report.adr031Enforced, true);
    assert.ok(report.sbom.components.length >= 20);
  });

  it('blocks AGPL, GPL, BSL, SSPL, UNLICENSED, and missing licenses', () => {
    for (const bad of ['AGPL-3.0-only', 'GPL-3.0-or-later', 'BSL-1.1', 'SSPL-1.0', 'UNLICENSED', '']) {
      assert.equal(evaluateSpdxExpression(bad).allowed, false, `Expected ${bad} to be rejected`);
    }
    for (const good of ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC', 'MPL-2.0', 'LGPL-2.1-or-later']) {
      assert.equal(evaluateSpdxExpression(good).allowed, true, `Expected ${good} to be allowed`);
    }
  });

  it('blocks all banned projects from OSS_CATALOG.md while allowing Go minio utility libs', () => {
    const banned = [
      'openimsdk/openim-sdk-core',
      'openim-sdk-core',
      'searxng/searxng',
      'openobserve/openobserve',
      'toeverything/AFFiNE',
      '@affine/core',
      'storytold/artcraft-services',
      '@blocknote/xl-multi-column',
      '@blocknote/xl-pdf-exporter',
      'stalwartlabs/mail-server',
      'forgejo/forgejo',
      'grafana/grafana',
      'minio/minio',
      'immich-app/immich',
      'Chocobozzz/PeerTube',
      'pixelfed/pixelfed',
      'makeplane/plane',
      'twentyhq/twenty',
      'element-hq/element-x',
      'gitnex/gitnex',
      'hashicorp/vault',
      'getlago/lago',
      'typesense/typesense',
      'livepeer/go-livepeer',
      'Alpaca-Network/Perplexica',
    ];
    for (const id of banned) {
      assert.ok(checkBannedProject(id), `Expected banned project match for ${id}`);
    }
    assert.equal(checkBannedProject('redis:7.4-alpine', { isDockerImage: true }), 'redis>=7.4 (use valkey)');
    assert.equal(checkBannedProject('valkey/valkey:8.0-alpine', { isDockerImage: true }), null);
    assert.equal(checkBannedProject('github.com/minio/minio-go/v7'), null);
    assert.equal(checkBannedProject('github.com/minio/sha256-simd'), null);
  });

  it('blocks commercial ee/ and enterprise/ directories and source imports, but ignores git objects/ee', () => {
    withTempDir(
      (dir) => {
        fs.mkdirSync(path.join(dir, 'src', 'ee'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'packages', 'enterprise'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'tests', 'repo.git', 'objects', 'ee'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@quant/test', license: 'MIT' }));
        fs.writeFileSync(
          path.join(dir, 'src', 'index.ts'),
          "import { billing } from './ee/billing.js';\nexport const x = billing;\n",
        );
        fs.writeFileSync(
          path.join(dir, 'src', 'app.py'),
          'from onyx.ee.auth import EnterpriseGuard\n',
        );
      },
      (dir) => {
        const violations = scanEePathsAndImports(dir);
        assert.ok(violations.some((v) => v.type === 'COMMERCIAL_EE_DIR' && v.subject === 'src/ee'));
        assert.ok(violations.some((v) => v.type === 'COMMERCIAL_EE_DIR' && v.subject === 'packages/enterprise'));
        assert.ok(!violations.some((v) => v.subject.includes('objects/ee')));
        assert.ok(violations.some((v) => v.type === 'COMMERCIAL_EE_IMPORT' && v.subject.includes('src/index.ts')));
        assert.ok(violations.some((v) => v.type === 'COMMERCIAL_EE_IMPORT' && v.subject.includes('src/app.py')));
      },
    );
  });

  it('enforces ADR-031 guard against consumer/admin/launcher UI apps in quant-platform', () => {
    withTempDir(
      (dir) => {
        fs.mkdirSync(path.join(dir, 'apps', 'quant-admin', 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'apps', 'quant-admin', 'package.json'),
          JSON.stringify({ name: '@quant/admin', license: 'MIT', dependencies: { next: '15.0.0' } }),
        );
        fs.writeFileSync(path.join(dir, 'apps', 'quant-admin', 'src', 'App.tsx'), 'export const App = () => null;\n');
      },
      (dir) => {
        const violations = scanAdr031(dir);
        assert.ok(violations.some((v) => v.type === 'ADR031_FORBIDDEN_APP_DIR'));
        assert.ok(violations.some((v) => v.type === 'ADR031_FORBIDDEN_UI_DEPENDENCY'));
        assert.ok(violations.some((v) => v.type === 'ADR031_FORBIDDEN_UI_FILE'));
      },
    );
  });

  it('catches secret leaks added in git diffs', () => {
    withTempDir(
      (dir) => {
        spawnSync('git', ['init'], { cwd: dir });
        spawnSync('git', ['config', 'user.email', 'ci@quantrinity.in'], { cwd: dir });
        spawnSync('git', ['config', 'user.name', 'QuantCI'], { cwd: dir });
        fs.writeFileSync(path.join(dir, 'README.md'), 'init\n');
        spawnSync('git', ['add', '.'], { cwd: dir });
        spawnSync('git', ['commit', '-m', 'init'], { cwd: dir });

        fs.writeFileSync(
          path.join(dir, 'leak.ts'),
          `export const gh = "${'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9'}";\n`,
        );
        spawnSync('git', ['add', 'leak.ts'], { cwd: dir });
      },
      (dir) => {
        const res = scanSecretsOnDiff(dir);
        assert.ok(res.violations.some((v) => v.type === 'SECRET_LEAK_IN_DIFF' && v.subject.includes('GITHUB_TOKEN')));
      },
    );
  });
});
