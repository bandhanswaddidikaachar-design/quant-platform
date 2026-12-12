import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  auditWorkspace,
  checkBannedProject,
  evaluateSpdxExpression,
} from './check-licenses.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, 'check-licenses.mjs');
const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');

function withTempWorkspace(setupFn, testFn) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-license-fw-'));
  try {
    setupFn(tempDir);
    return testFn(tempDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

describe('QuantOS License Firewall', () => {
  it('passes cleanly (exit code 0) across all real quant-* repositories in workspace', () => {
    const run = spawnSync(process.execPath, [CLI_PATH, '--root', WORKSPACE_ROOT, '--json'], {
      encoding: 'utf8',
    });

    assert.equal(
      run.status,
      0,
      `Expected exit code 0 across all real repos, got ${run.status}.\nSTDERR:\n${run.stderr}\nSTDOUT:\n${run.stdout}`,
    );

    const report = JSON.parse(run.stdout);
    assert.equal(report.ok, true);
    const minRepos = process.env.CI ? 1 : 11;
    assert.ok(
      report.reposScanned >= minRepos,
      `Expected at least ${minRepos} quant-* repositories, got ${report.reposScanned}`,
    );
    assert.equal(report.violations.length, 0);
    const minUpstreams = process.env.CI ? 5 : 50;
    assert.ok(report.totalUpstreams >= minUpstreams, `Expected at least ${minUpstreams} verified upstream entries`);
  });

  it('fails closed (exit code 1) when a synthetic fixture contains AGPL-3.0', () => {
    withTempWorkspace(
      (dir) => {
        const repoDir = path.join(dir, 'quant-tainted');
        fs.mkdirSync(repoDir, { recursive: true });
        fs.writeFileSync(
          path.join(repoDir, 'REPO_MANIFEST.json'),
          JSON.stringify(
            {
              schemaVersion: '1.0.0',
              name: 'quant-tainted',
              upstreams: [
                {
                  repo: 'someorg/tainted-mail',
                  license: 'AGPL-3.0-only',
                  pattern: 'sidecar',
                },
              ],
            },
            null,
            2,
          ),
        );
      },
      (dir) => {
        const run = spawnSync(process.execPath, [CLI_PATH, '--root', dir, '--json'], {
          encoding: 'utf8',
        });
        assert.equal(run.status, 1, 'AGPL-3.0 fixture MUST exit with code 1');
        const report = JSON.parse(run.stdout);
        assert.equal(report.ok, false);
        assert.ok(
          report.violations.some((v) => v.type === 'BANNED_LICENSE'),
          'Expected BANNED_LICENSE violation for AGPL-3.0',
        );
      },
    );
  });

  it('fails closed (exit code 1) when a synthetic fixture contains MinIO even with fake Apache-2.0 label', () => {
    withTempWorkspace(
      (dir) => {
        const repoDir = path.join(dir, 'quant-storage-bad');
        fs.mkdirSync(repoDir, { recursive: true });
        fs.writeFileSync(
          path.join(repoDir, 'REPO_MANIFEST.json'),
          JSON.stringify(
            {
              schemaVersion: '1.0.0',
              name: 'quant-storage-bad',
              upstreams: [
                {
                  repo: 'minio/minio',
                  license: 'Apache-2.0',
                  pattern: 'sidecar',
                },
              ],
            },
            null,
            2,
          ),
        );
      },
      (dir) => {
        const run = spawnSync(process.execPath, [CLI_PATH, '--root', dir, '--json'], {
          encoding: 'utf8',
        });
        assert.equal(run.status, 1, 'MinIO fixture MUST exit with code 1');
        const report = JSON.parse(run.stdout);
        assert.equal(report.ok, false);
        assert.ok(
          report.violations.some((v) => v.type === 'BANNED_PROJECT' && v.subject === 'minio/minio'),
          'Expected BANNED_PROJECT violation for minio/minio',
        );
      },
    );
  });

  it('fails closed on UNLICENSED package.json and banned container images in docker-compose.yml', () => {
    withTempWorkspace(
      (dir) => {
        const repoDir = path.join(dir, 'quant-bad-pkg');
        fs.mkdirSync(repoDir, { recursive: true });
        fs.writeFileSync(
          path.join(repoDir, 'package.json'),
          JSON.stringify({
            name: '@quant/bad-test',
            license: 'UNLICENSED',
            dependencies: {
              typesense: '^2.0.0',
            },
          }),
        );
        fs.writeFileSync(
          path.join(repoDir, 'docker-compose.yml'),
          ['services:', '  viz:', '    image: grafana/grafana:11.0.0', '  cache:', '    image: redis:7.4-alpine'].join('\n'),
        );
      },
      (dir) => {
        const report = auditWorkspace(dir);
        assert.equal(report.ok, false);
        assert.ok(report.violations.some((v) => v.type === 'BANNED_LICENSE'));
        assert.ok(report.violations.some((v) => v.type === 'BANNED_DEPENDENCY'));
        assert.ok(
          report.violations.some(
            (v) => v.type === 'BANNED_IMAGE' && v.subject.includes('grafana'),
          ),
        );
        assert.ok(
          report.violations.some(
            (v) => v.type === 'BANNED_IMAGE' && v.subject.includes('redis:7.4'),
          ),
        );
      },
    );
  });

  it('evaluates compound SPDX expressions accurately without false positives', () => {
    assert.equal(evaluateSpdxExpression('MIT OR Apache-2.0').allowed, true);
    assert.equal(evaluateSpdxExpression('(BSD-3-Clause AND MIT)').allowed, true);
    assert.equal(evaluateSpdxExpression('MPL-2.0').allowed, true);
    assert.equal(evaluateSpdxExpression('LGPL-2.1-or-later').allowed, true);
    assert.equal(evaluateSpdxExpression('MIT AND GPL-3.0-only').allowed, false);
    assert.equal(evaluateSpdxExpression('SSPL-1.0').allowed, false);
    assert.equal(evaluateSpdxExpression('BSL-1.1').allowed, false);
    assert.equal(evaluateSpdxExpression('RSALv2').allowed, false);
    assert.equal(evaluateSpdxExpression('').allowed, false);

    assert.equal(checkBannedProject('rustfs/rustfs'), null);
    assert.equal(checkBannedProject('valkey/valkey:8-alpine', { isDockerImage: true }), null);
    assert.equal(checkBannedProject('persesdev/perses:v0.50.0', { isDockerImage: true }), null);
    assert.equal(checkBannedProject('openbao/openbao:2.1.0', { isDockerImage: true }), null);
    assert.equal(checkBannedProject('stalwartlabs/mail-server'), 'stalwart');
  });

  it('fails closed on missing license for publishable or third-party packages and banned license on private packages', () => {
    withTempWorkspace(
      (dir) => {
        const pubDir = path.join(dir, 'quant-pub');
        fs.mkdirSync(pubDir, { recursive: true });
        fs.writeFileSync(
          path.join(pubDir, 'package.json'),
          JSON.stringify({ name: '@quant/publishable-no-license', version: '1.0.0' }),
        );

        const privBadDir = path.join(dir, 'quant-priv-bad');
        fs.mkdirSync(privBadDir, { recursive: true });
        fs.writeFileSync(
          path.join(privBadDir, 'package.json'),
          JSON.stringify({
            name: '@quant/private-agpl',
            private: true,
            license: 'AGPL-3.0',
          }),
        );
      },
      (dir) => {
        const report = auditWorkspace(dir);
        assert.equal(report.ok, false);
        assert.equal(report.violations.length, 2);
      },
    );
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
    assert.equal(evaluateSpdxExpression('Apache-2.0 AND CC0-1.0').allowed, true);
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

    withTempWorkspace(
      (dir) => {
        const repoDir = path.join(dir, 'quant-harvest-bad');
        fs.mkdirSync(repoDir, { recursive: true });
        fs.writeFileSync(
          path.join(repoDir, 'REPO_MANIFEST.json'),
          JSON.stringify(
            {
              schemaVersion: '1.0.0',
              name: 'quant-harvest-bad',
              upstreams: [
                { repo: 'CherryHQ/cherry-studio', license: 'AGPL-3.0-only', pattern: 'sidecar' },
                { repo: 'langgenius/dify', license: 'Apache-2.0', pattern: 'sidecar' },
              ],
            },
            null,
            2,
          ),
        );
      },
      (dir) => {
        const report = auditWorkspace(dir);
        assert.equal(report.ok, false);
        assert.ok(
          report.violations.some(
            (v) => v.type === 'BANNED_PROJECT' && v.subject === 'CherryHQ/cherry-studio',
          ),
        );
        assert.ok(
          report.violations.some(
            (v) => v.type === 'BANNED_PROJECT' && v.subject === 'langgenius/dify',
          ),
        );
      },
    );
  });
});
