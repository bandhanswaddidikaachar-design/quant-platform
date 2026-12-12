import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { QuantSandboxService } from '../../services/sandbox/sandbox-service.mjs';

const PINNED_IMAGE = 'node:24-alpine@sha256:0000000000000000000000000000000000000000000000000000000000000001';

describe('Phase 5 I1 — QuantSandboxService & Operator Control Plane', () => {
  it('defaults to fail-closed docker mode, enforces quotas, out-of-band single-use approvals, workspace containment, and session expiry', async () => {
    let clock = 1_000_000;

    // Default service refuses unsafe host execution
    const defaultSvc = new QuantSandboxService();
    assert.equal(defaultSvc.runner.mode, 'docker');

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-p5-sbx-'));
    try {
      const svc = new QuantSandboxService({
        mode: 'policy-dry-run-local',
        allowUnsafeLocalTestOnly: true,
        maxConcurrentPerTenant: 2,
        defaultSessionTtlMs: 5_000,
        now: () => clock,
      });

      const s1 = svc.createSession({ tenantId: 't-a', workspaceId: 'ws-1', tenantWorkspaceRoot: workDir });
      const s2 = svc.createSession({ tenantId: 't-a', workspaceId: 'ws-1', tenantWorkspaceRoot: workDir });
      const s3 = svc.createSession({ tenantId: 't-a', workspaceId: 'ws-1', tenantWorkspaceRoot: workDir });
      assert.equal(s1.ok, true);
      assert.equal(s2.ok, true);
      assert.equal(s3.ok, false);
      assert.equal(s3.code, 'SANDBOX_QUOTA_EXCEEDED');

      // Cross-tenant access denied
      const cross = svc.executeOperatorAction({
        sessionId: s1.session.sessionId,
        tenantId: 't-b',
        actionType: 'click',
        target: 'button#save',
      });
      assert.equal(cross.code, 'SANDBOX_TENANT_MISMATCH');

      // Destructive action denied WITHOUT echoing any token/digest
      const blocked = svc.executeOperatorAction({
        sessionId: s1.session.sessionId,
        tenantId: 't-a',
        actionType: 'delete',
        target: 'invoice-99',
      });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.code, 'OPERATOR_CONFIRMATION_REQUIRED');
      assert.equal('expectedDigest' in blocked, false);
      assert.equal('approvalToken' in blocked, false);

      // Out-of-band approval issued by authenticated approver succeeds ONCE, replay fails
      const issued = svc.issueDestructiveApproval({
        sessionId: s1.session.sessionId,
        tenantId: 't-a',
        approverId: 'owner@quantrinity.in',
        actionType: 'delete',
        target: 'invoice-99',
      });
      assert.equal(issued.ok, true);

      const confirmed = svc.executeOperatorAction({
        sessionId: s1.session.sessionId,
        tenantId: 't-a',
        actionType: 'delete',
        target: 'invoice-99',
        approvalId: issued.approvalId,
        approvalToken: issued.approvalToken,
      });
      assert.equal(confirmed.ok, true);

      // Replay of same single-use approval fails closed
      const replay = svc.executeOperatorAction({
        sessionId: s1.session.sessionId,
        tenantId: 't-a',
        actionType: 'delete',
        target: 'invoice-99',
        approvalId: issued.approvalId,
        approvalToken: issued.approvalToken,
      });
      assert.equal(replay.ok, false);
      assert.equal(replay.code, 'OPERATOR_CONFIRMATION_REQUIRED');

      // Mount outside tenantWorkspaceRoot is rejected
      const outsideMount = await svc.executeCommand({
        sessionId: s1.session.sessionId,
        tenantId: 't-a',
        spec: { image: PINNED_IMAGE, network: 'none', mounts: [{ src: os.tmpdir(), dst: '/workspace', mode: 'rw' }] },
        command: [process.execPath, '-e', 'console.log(1)'],
      });
      assert.equal(outsideMount.ok, false);
      assert.equal(outsideMount.code, 'SANDBOX_MOUNT_DENIED');

      // Mount inside tenantWorkspaceRoot succeeds with artifact hashing
      const run = await svc.executeCommand({
        sessionId: s1.session.sessionId,
        tenantId: 't-a',
        spec: { image: PINNED_IMAGE, network: 'none', mounts: [{ src: workDir, dst: '/workspace', mode: 'rw' }] },
        command: [process.execPath, '-e', 'require("node:fs").writeFileSync("out.txt", "phase5")'],
      });
      assert.equal(run.ok, true);
      assert.equal(run.artifacts.length, 1);

      // Session expires after TTL and cleans up runner session
      clock += 6_000;
      const afterExpiry = svc.executeOperatorAction({
        sessionId: s1.session.sessionId,
        tenantId: 't-a',
        actionType: 'click',
        target: 'button#ok',
      });
      assert.equal(afterExpiry.code, 'SANDBOX_SESSION_EXPIRED');
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
