import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildDockerRunArgs, validateSandboxSpec } from '../../spikes/opensandbox/spec.mjs';
import { OpenSandboxRunner } from '../../spikes/opensandbox/runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLATFORM_ROOT = path.resolve(__dirname, '../..');
const COMPOSE_PATH = path.join(PLATFORM_ROOT, 'spikes/opensandbox/compose.spike.yaml');

const BASE_SPEC = {
  tenantId: 'tenant-alpha',
  sessionId: 'sess-001',
  image: 'node:24-alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001',
  cpu: 0.5,
  memMiB: 256,
  pidsLimit: 64,
  timeoutMs: 3000,
  network: 'none',
  mounts: [],
  env: {},
};

describe('OpenSandbox Phase 2 Spike & Escape Baseline (D1)', () => {
  it('blocks host Docker socket mounts, sensitive paths, arbitrary host mounts outside tenant root, and Docker option injection via image', () => {
    const tenantRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-sbx-root-'));
    try {
      for (const badSrc of [
        '/var/run/docker.sock',
        '//./pipe/docker_engine',
        '/proc',
        '/dev',
        '/sys',
        '/etc/passwd',
        '../outside',
        os.tmpdir(), // outside tenantRoot!
      ]) {
        const res = validateSandboxSpec({
          ...BASE_SPEC,
          tenantWorkspaceRoot: tenantRoot,
          mounts: [{ src: badSrc, dst: '/workspace', mode: 'rw' }],
        });
        assert.equal(res.ok, false, `Expected mount denial for ${badSrc}`);
        assert.equal(res.code, 'SANDBOX_MOUNT_DENIED');
      }

      // /workspace-evil dst prefix trick rejected
      const badDst = validateSandboxSpec({
        ...BASE_SPEC,
        tenantWorkspaceRoot: tenantRoot,
        mounts: [{ src: tenantRoot, dst: '/workspace-evil', mode: 'rw' }],
      });
      assert.equal(badDst.ok, false);
      assert.equal(badDst.code, 'SANDBOX_MOUNT_DENIED');

      // Docker flag injection via spec.image rejected
      const flagInject = validateSandboxSpec({ ...BASE_SPEC, image: '--privileged' });
      assert.equal(flagInject.ok, false);
      assert.equal(flagInject.code, 'SANDBOX_INVALID_SPEC');

      // Mutable image tag without @sha256 rejected
      const mutableImg = validateSandboxSpec({ ...BASE_SPEC, image: 'node:24-alpine' });
      assert.equal(mutableImg.ok, false);
      assert.equal(mutableImg.code, 'SANDBOX_INVALID_SPEC');
    } finally {
      fs.rmSync(tenantRoot, { recursive: true, force: true });
    }
  });

  it('blocks unrestricted network modes, un-enforced allowlists, and raw secrets in env', () => {
    assert.equal(validateSandboxSpec({ ...BASE_SPEC, network: 'host' }).code, 'SANDBOX_NETWORK_DENIED');
    assert.equal(validateSandboxSpec({ ...BASE_SPEC, network: 'bridge' }).code, 'SANDBOX_NETWORK_DENIED');
    assert.equal(validateSandboxSpec({ ...BASE_SPEC, network: { allowlist: ['api.example.com'] } }).code, 'SANDBOX_NETWORK_DENIED');

    const rawSecret = validateSandboxSpec({
      ...BASE_SPEC,
      env: { LEAKED: 'sk-DUMMY_FIXTURE_NOT_REAL_1234567890' },
    });
    assert.equal(rawSecret.ok, false);
    assert.equal(rawSecret.code, 'SANDBOX_SECRET_DENIED');
  });

  it('builds hardened Docker run arguments and fails closed if host mode is requested without explicit test opt-in', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-sbx-args-'));
    try {
      const built = buildDockerRunArgs(
        { ...BASE_SPEC, tenantWorkspaceRoot: dir, mounts: [{ src: dir, dst: '/workspace', mode: 'rw' }] },
        ['node', '-e', 'console.log("ok")'],
      );
      assert.equal(built.ok, true);
      for (const flag of [
        '--rm',
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges:true',
        '--user=65534:65534',
        '--network=none',
        '--pids-limit=64',
        '--cpus=0.5',
        '--memory=256m',
      ]) {
        assert.ok(built.args.includes(flag), `Missing mandatory hardening flag: ${flag}`);
      }

      // Runner refuses non-docker host mode unless explicit test opt-in is passed
      const lockedRunner = new OpenSandboxRunner({ mode: 'policy-dry-run-local' });
      const denied = await lockedRunner.run(BASE_SPEC, [process.execPath, '-e', 'console.log(1)']);
      assert.equal(denied.ok, false);
      assert.equal(denied.code, 'SANDBOX_DOCKER_REQUIRED');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles timeout teardown, spawn ENOENT errors cleanly, stdout cap, SHA-256 artifacts, and cross-tenant attach denial', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-sbx-work-'));
    try {
      const runner = new OpenSandboxRunner({ mode: 'policy-dry-run-local', allowUnsafeLocalTestOnly: true });

      // Spawn ENOENT resolves cleanly (no unhandled error event)
      const missingBin = await runner.run(
        { ...BASE_SPEC, sessionId: 'sess-enoent' },
        ['__nonexistent_quant_binary_xyz__'],
      );
      assert.equal(missingBin.ok, false);
      assert.equal(missingBin.code, 'SANDBOX_SPAWN_FAILED');

      // Timeout teardown
      const timed = await runner.run(
        { ...BASE_SPEC, sessionId: 'sess-timeout', timeoutMs: 250 },
        [process.execPath, '-e', 'setInterval(() => {}, 1000)'],
      );
      assert.equal(timed.ok, true);
      assert.equal(timed.timedOut, true);
      assert.equal(timed.exitCode, 124);

      // Output cap
      const capped = await runner.run(
        { ...BASE_SPEC, sessionId: 'sess-fill', maxOutputBytes: 512, timeoutMs: 3000 },
        [process.execPath, '-e', 'process.stdout.write("A".repeat(4096))'],
      );
      assert.equal(capped.ok, true);
      assert.equal(capped.outputTruncated, true);
      assert.equal(Buffer.byteLength(capped.stdout, 'utf8'), 512);

      // Workspace artifact SHA-256 + cross-tenant attach denial
      const art = await runner.run(
        {
          ...BASE_SPEC,
          sessionId: 'sess-art',
          tenantWorkspaceRoot: workspace,
          mounts: [{ src: workspace, dst: '/workspace', mode: 'rw' }],
        },
        [process.execPath, '-e', 'require("node:fs").writeFileSync("result.txt", "verified-output")'],
      );
      assert.equal(art.ok, true);
      assert.equal(art.artifacts[0].path, 'result.txt');
      assert.match(art.artifacts[0].sha256, /^[0-9a-f]{64}$/);
      assert.equal(runner.attach('sess-art', 'tenant-alpha').ok, true);
      assert.equal(runner.attach('sess-art', 'tenant-beta').code, 'SANDBOX_TENANT_MISMATCH');
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('validates spikes/opensandbox/compose.spike.yaml with docker compose config when Docker CLI is present', () => {
    const rawNoComments = fs
      .readFileSync(COMPOSE_PATH, 'utf8')
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    assert.equal(/docker\.sock/i.test(rawNoComments), false);
    assert.equal(/ee\/|enterprise\//i.test(rawNoComments), false);

    const check = spawnSync('docker', ['compose', '-f', COMPOSE_PATH, 'config', '--quiet'], {
      cwd: PLATFORM_ROOT,
      encoding: 'utf8',
    });
    if (!check.error) {
      assert.equal(check.status, 0, `docker compose config failed: ${check.stderr}`);
    }
  });
});
