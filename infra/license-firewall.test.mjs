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
const CLI_PATH = path.resolve(__dirname, 'license-firewall.mjs');
const REPORT_SCHEMA = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'firewall-report-schema.json'), 'utf8'),
);

function withTempDir(setupFn, testFn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-fw-v2-'));
  try {
    setupFn(dir);
    return testFn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function schemaTypeMatches(value, type) {
  switch (type) {
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    default:
      return true;
  }
}

function validateSchema(value, schema, at = '$') {
  if (!schema || typeof schema !== 'object') return;
  if (Object.prototype.hasOwnProperty.call(schema, 'const')) {
    assert.deepEqual(value, schema.const, `${at} must equal ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum)) {
    assert.ok(schema.enum.includes(value), `${at} must be one of ${schema.enum.join(', ')}`);
  }
  if (schema.type) {
    assert.ok(schemaTypeMatches(value, schema.type), `${at} must be ${schema.type}`);
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number') {
      assert.ok(value.length >= schema.minLength, `${at} must be at least ${schema.minLength} chars`);
    }
    if (schema.pattern) {
      assert.ok(new RegExp(schema.pattern).test(value), `${at} must match ${schema.pattern}`);
    }
  }
  if (typeof value === 'number' && typeof schema.minimum === 'number') {
    assert.ok(value >= schema.minimum, `${at} must be >= ${schema.minimum}`);
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, i) => validateSchema(item, schema.items, `${at}[${i}]`));
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required ?? []) {
      assert.ok(Object.prototype.hasOwnProperty.call(value, key), `${at} missing required "${key}"`);
    }
    if (schema.additionalProperties === false && schema.properties) {
      for (const key of Object.keys(value)) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(schema.properties, key),
          `${at} has unexpected property "${key}"`,
        );
      }
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        validateSchema(value[key], sub, `${at}.${key}`);
      }
    }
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

  it('rejects NOASSERTION/NONE/LobeHub/DeepSeek licenses and accepts CC0-1.0', () => {
    const banned = [
      'NOASSERTION',
      'noassertion',
      'NONE',
      'none',
      'LobeHub Community License',
      'LobeHub-Community-License',
      'DeepSeek-License',
      'DeepSeek_License',
    ];
    for (const lic of banned) {
      const res = evaluateSpdxExpression(lic);
      assert.equal(res.allowed, false, `Expected ${lic} to be rejected`);
      assert.equal(res.banned, true, `Expected ${lic} to be hard-banned (fail-closed)`);
    }
    assert.equal(evaluateSpdxExpression('CC0-1.0').allowed, true);
    assert.equal(evaluateSpdxExpression('MIT OR CC0-1.0').allowed, true);
  });

  it('catches Phase 1 OSS-harvest banned projects (Western + Chinese)', () => {
    const banned = [
      'CherryHQ/cherry-studio',
      'cherry-studio',
      'lobehub/lobehub',
      '@lobehub/lobe-chat',
      'lobe-chat',
      'langgenius/dify',
      'OpenBMB/PilotDeck',
      'pilotdeck',
      'zaidmukaddam/scira',
      'khoj-ai/khoj',
      'opendatalab/MinerU',
      'mineru',
      'OmniVoice',
      'omnivoice',
    ];
    for (const id of banned) {
      assert.ok(checkBannedProject(id), `Expected banned project match for ${id}`);
    }
    for (const safe of ['modify', 'edify', 'minerva', 'omnivore', 'scirocco', 'lobes']) {
      assert.equal(checkBannedProject(safe), null, `Unexpected false positive for ${safe}`);
    }
  });

  it('blocks Bifrost-style enterprise paths, commercial dirs, *.ee.* files, and commercial imports', () => {
    withTempDir(
      (dir) => {
        fs.mkdirSync(path.join(dir, 'docs', 'enterprise'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'docs', 'enterprise', 'rbac.md'), '# RBAC\n');
        fs.mkdirSync(path.join(dir, 'examples', 'k8s', 'enterprise'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'examples', 'k8s', 'enterprise', 'values.yaml'), 'replicas: 1\n');
        fs.mkdirSync(path.join(dir, 'ui', 'app', '_fallbacks', 'enterprise'), { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'ui', 'app', '_fallbacks', 'enterprise', 'index.ts'),
          'export const fallback = null;\n',
        );
        fs.mkdirSync(path.join(dir, 'src', 'commercial'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'src', 'premium'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'src', 'proprietary'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'src', 'billing.ee.ts'), "export const billing = 'ee';\n");
        fs.writeFileSync(
          path.join(dir, 'src', 'imports.ts'),
          [
            "import { a } from './commercial/billing.js';",
            "import { b } from './premium/plan.js';",
            "import { c } from '@quant/proprietary/audit';",
            "import { d } from './billing.ee';",
            'export const ok = [a, b, c, d];',
            '',
          ].join('\n'),
        );
      },
      (dir) => {
        const violations = scanEePathsAndImports(dir);
        for (const subject of [
          'docs/enterprise',
          'examples/k8s/enterprise',
          'ui/app/_fallbacks/enterprise',
          'src/commercial',
          'src/premium',
          'src/proprietary',
        ]) {
          assert.ok(
            violations.some((v) => v.type === 'COMMERCIAL_EE_DIR' && v.subject === subject),
            `Expected COMMERCIAL_EE_DIR violation for ${subject}`,
          );
        }
        assert.ok(
          violations.some((v) => v.type === 'COMMERCIAL_EE_FILE' && v.subject === 'src/billing.ee.ts'),
          'Expected COMMERCIAL_EE_FILE violation for src/billing.ee.ts',
        );
        for (const marker of [
          './commercial/billing.js',
          './premium/plan.js',
          '@quant/proprietary/audit',
          './billing.ee',
        ]) {
          assert.ok(
            violations.some((v) => v.type === 'COMMERCIAL_EE_IMPORT' && v.message.includes(marker)),
            `Expected COMMERCIAL_EE_IMPORT violation for ${marker}`,
          );
        }
      },
    );
  });

  it('writes a schema-valid --report-out JSON report without changing exit codes', () => {
    withTempDir(
      (dir) => {
        const good = path.join(dir, 'good');
        fs.mkdirSync(good, { recursive: true });
        fs.writeFileSync(
          path.join(good, 'package.json'),
          JSON.stringify({ name: 'report-fixture', license: 'MIT' }),
        );

        const bad = path.join(dir, 'bad');
        fs.mkdirSync(bad, { recursive: true });
        fs.writeFileSync(
          path.join(bad, 'package.json'),
          JSON.stringify({ name: 'bad-fixture', license: 'AGPL-3.0-only' }),
        );
      },
      (dir) => {
        const goodOut = path.join(dir, 'reports', 'good.json');
        const goodRun = spawnSync(
          process.execPath,
          [CLI_PATH, '--root', path.join(dir, 'good'), '--report-out', goodOut],
          { encoding: 'utf8' },
        );
        assert.equal(goodRun.status, 0, `Expected exit 0, got ${goodRun.status}. STDERR: ${goodRun.stderr}`);
        const goodReport = JSON.parse(fs.readFileSync(goodOut, 'utf8'));
        validateSchema(goodReport, REPORT_SCHEMA);
        assert.equal(goodReport.verdict, 'ALLOW');
        assert.equal(goodReport.ok, true);

        const badOut = path.join(dir, 'reports', 'bad.json');
        const badRun = spawnSync(
          process.execPath,
          [CLI_PATH, '--root', path.join(dir, 'bad'), '--report-out', badOut],
          { encoding: 'utf8' },
        );
        assert.equal(badRun.status, 1, `Expected exit 1, got ${badRun.status}. STDERR: ${badRun.stderr}`);
        const badReport = JSON.parse(fs.readFileSync(badOut, 'utf8'));
        validateSchema(badReport, REPORT_SCHEMA);
        assert.equal(badReport.verdict, 'DENY');
        assert.equal(badReport.ok, false);
        assert.ok(badReport.violations.some((v) => v.type === 'BANNED_LICENSE'));
      },
    );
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
