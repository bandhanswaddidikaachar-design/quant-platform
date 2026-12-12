import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  WorkflowEngine,
  WorkflowError,
  computeArgsDigest,
  registeredStepKinds,
  signApproval,
  type ApprovalRecord,
  type StepExecutionContext,
  type WorkflowActor,
  type WorkflowDefinition,
  type WorkflowHandlers,
  type WorkflowStepDefinition,
  type WorkflowStepKind,
} from '../src/index.js';

const KEY = 'quant-workflow-test-hmac-key-2026-0123456789';
const actor: WorkflowActor = { sub: 'user-alice', tenantId: 'tenant-a' };

const tempDirectories: string[] = [];

function makeTempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'quant-workflow-'));
  tempDirectories.push(directory);
  return directory;
}

function definition(workflowId: string, steps: WorkflowStepDefinition[]): WorkflowDefinition {
  return { workflowId, name: 'invoice-settlement', steps };
}

interface ApprovalOptions {
  readonly workflowId: string;
  readonly stepId: string;
  readonly argsDigest: string;
  readonly tenantId?: string;
  readonly approvedBy?: string;
  readonly jti?: string;
  readonly ttlMs?: number;
  readonly signingKey?: string;
}

function mintApproval(options: ApprovalOptions): ApprovalRecord {
  const now = Date.now();
  return signApproval(
    {
      workflowId: options.workflowId,
      tenantId: options.tenantId ?? actor.tenantId,
      approvedBy: options.approvedBy ?? actor.sub,
      stepId: options.stepId,
      argsDigest: options.argsDigest,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + (options.ttlMs ?? 60_000)).toISOString(),
      jti: options.jti ?? `jti-${Math.random().toString(16).slice(2)}`,
    },
    options.signingKey ?? KEY,
  );
}

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('closed step-kind registry — no shell execution surface exists', () => {
  it('registers exactly read, transform, approve and write', () => {
    expect([...registeredStepKinds]).toEqual(['read', 'transform', 'approve', 'write']);
    expect(
      registeredStepKinds.some((kind) =>
        ['shell', 'exec', 'bash', 'powershell', 'spawn', 'script'].includes(kind),
      ),
    ).toBe(false);
  });

  it('rejects shell/exec/bash/powershell/spawn/script steps at draft time', async () => {
    const engine = new WorkflowEngine({
      checkpointDir: makeTempDir(),
      approvalSigningKey: KEY,
    });

    for (const kind of ['shell', 'exec', 'bash', 'powershell', 'spawn', 'script']) {
      const unsafeStep = { id: 'unsafe', kind: kind as unknown as WorkflowStepKind };
      await expect(
        engine.draft(definition(`wf-shell-${kind}`, [unsafeStep]), actor),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_STEP_KIND' });
    }
  });

  it('rejects attempts to register a handler under a shell-like step kind', () => {
    try {
      new WorkflowEngine({
        checkpointDir: makeTempDir(),
        approvalSigningKey: KEY,
        handlers: { shell: () => 'nope' } as unknown as WorkflowHandlers,
      });
      expect.unreachable('engine construction must fail for a shell handler');
    } catch (error) {
      expect(error).toBeInstanceOf(WorkflowError);
      expect((error as WorkflowError).code).toBe('UNSUPPORTED_STEP_KIND');
    }
  });
});

describe('draft -> approve -> execute lifecycle', () => {
  it('runs read, awaits a signed approval, executes write, and completes with a durable audit trail', async () => {
    const directory = makeTempDir();
    const readCalls: StepExecutionContext[] = [];
    const writeCalls: StepExecutionContext[] = [];
    const engine = new WorkflowEngine({
      checkpointDir: directory,
      approvalSigningKey: KEY,
      handlers: {
        read: (context) => {
          readCalls.push(context);
          return { found: true, invoiceId: context.args.invoiceId };
        },
        write: (context) => {
          writeCalls.push(context);
          return { written: true, invoiceId: context.args.invoiceId };
        },
      },
    });

    const workflowId = 'wf-e2e-001';
    const writeArgs = { invoiceId: 'inv-42', amount: 1250 };
    const drafted = await engine.draft(
      definition(workflowId, [
        { id: 'load', kind: 'read', arguments: { invoiceId: 'inv-42' } },
        { id: 'settle', kind: 'write', arguments: writeArgs },
      ]),
      actor,
    );
    expect(drafted.status).toBe('draft');

    await expect(
      engine.execute(workflowId, actor, { idempotencyKey: 'run-1' }),
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });

    const awaiting = engine.getCheckpoint(workflowId);
    expect(awaiting).not.toBeNull();
    expect(awaiting?.status).toBe('awaiting_approval');
    expect(awaiting?.currentStepIndex).toBe(1);
    expect(awaiting?.steps[0]?.status).toBe('completed');
    expect(awaiting?.steps[1]?.status).toBe('pending');
    expect(readCalls).toHaveLength(1);
    expect(writeCalls).toHaveLength(0);

    const approval = mintApproval({
      workflowId,
      stepId: 'settle',
      argsDigest: computeArgsDigest(writeArgs),
      jti: 'jti-settle-1',
    });
    const completed = await engine.execute(workflowId, actor, {
      approval,
      idempotencyKey: 'run-2',
    });

    expect(completed.status).toBe('completed');
    expect(completed.result).toEqual({ written: true, invoiceId: 'inv-42' });
    expect(completed.lastIdempotencyKey).toBe('run-2');
    expect(readCalls).toHaveLength(1);
    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0]?.args).toEqual(writeArgs);
    expect(completed.steps[0]?.result).toEqual({ found: true, invoiceId: 'inv-42' });
    expect(completed.steps[1]?.approvalJti).toBe('jti-settle-1');
    expect(completed.usedApprovalJtis).toEqual(['jti-settle-1']);

    const auditTypes = completed.audit.map((entry) => entry.type);
    expect(auditTypes).toEqual(
      expect.arrayContaining([
        'workflow_drafted',
        'step_completed',
        'approval_required',
        'approval_consumed',
        'workflow_completed',
      ]),
    );

    const reloaded = new WorkflowEngine({
      checkpointDir: directory,
      approvalSigningKey: KEY,
    }).getCheckpoint(workflowId);
    expect(reloaded?.status).toBe('completed');
    expect(reloaded?.audit).toHaveLength(completed.audit.length);
    expect(reloaded?.usedApprovalJtis).toEqual(['jti-settle-1']);
  });

  it('denies an unapproved write with APPROVAL_REQUIRED without invoking the write handler', async () => {
    const engine = new WorkflowEngine({
      checkpointDir: makeTempDir(),
      approvalSigningKey: KEY,
      handlers: {
        write: () => {
          throw new Error('write handler must not run without approval');
        },
      },
    });

    const workflowId = 'wf-unapproved-001';
    const args = { amount: 99 };
    await engine.draft(definition(workflowId, [{ id: 'charge', kind: 'write', arguments: args }]), actor);

    await expect(engine.execute(workflowId, actor)).rejects.toMatchObject({
      code: 'APPROVAL_REQUIRED',
    });
    const checkpoint = engine.getCheckpoint(workflowId);
    expect(checkpoint?.status).toBe('awaiting_approval');
    expect(checkpoint?.steps[0]?.status).toBe('pending');
    expect(checkpoint?.audit.some((entry) => entry.type === 'approval_required')).toBe(true);
  });
});

describe('crash and process-kill recovery', () => {
  it('resumes from a brand-new engine on the same checkpoint directory without re-running step 1', async () => {
    const directory = makeTempDir();
    const workflowId = 'wf-crash-001';
    const writeArgs = { shard: 1, applied: true };

    let firstEngineReadCalls = 0;
    let secondEngineReadCalls = 0;
    let writeCalls = 0;

    const firstEngine = new WorkflowEngine({
      checkpointDir: directory,
      approvalSigningKey: KEY,
      handlers: {
        read: () => {
          firstEngineReadCalls += 1;
          return { phase: 'read-from-first-process' };
        },
        write: () => {
          throw new Error('the crashed engine must never reach the write step');
        },
      },
    });

    await firstEngine.draft(
      definition(workflowId, [
        { id: 'read-1', kind: 'read', arguments: { shard: 1 } },
        { id: 'write-1', kind: 'write', arguments: writeArgs },
      ]),
      actor,
    );

    await expect(firstEngine.execute(workflowId, actor)).rejects.toMatchObject({
      code: 'APPROVAL_REQUIRED',
    });
    expect(firstEngineReadCalls).toBe(1);

    const crashed = firstEngine.getCheckpoint(workflowId);
    expect(crashed?.status).toBe('awaiting_approval');
    expect(crashed?.steps[0]?.status).toBe('completed');
    expect(crashed?.steps[1]?.status).toBe('pending');

    const secondEngine = new WorkflowEngine({
      checkpointDir: directory,
      approvalSigningKey: KEY,
      handlers: {
        read: () => {
          secondEngineReadCalls += 1;
          return { phase: 'must-not-run' };
        },
        write: (context) => {
          writeCalls += 1;
          return { applied: context.args.applied };
        },
      },
    });

    const approval = mintApproval({
      workflowId,
      stepId: 'write-1',
      argsDigest: computeArgsDigest(writeArgs),
    });
    const completed = await secondEngine.execute(workflowId, actor, { approval });

    expect(secondEngineReadCalls).toBe(0);
    expect(writeCalls).toBe(1);
    expect(completed.status).toBe('completed');
    expect(completed.steps[0]?.result).toEqual({ phase: 'read-from-first-process' });
    expect(completed.steps[1]?.result).toEqual({ applied: true });
  });
});

describe('idempotency', () => {
  it('never re-invokes the write handler for repeated execute calls with the same or a different key', async () => {
    const directory = makeTempDir();
    const workflowId = 'wf-idempotent-001';
    const args = { amount: 10 };
    let writeCalls = 0;

    const engine = new WorkflowEngine({
      checkpointDir: directory,
      approvalSigningKey: KEY,
      handlers: {
        write: () => {
          writeCalls += 1;
          return { applied: true, receipts: writeCalls };
        },
      },
    });

    await engine.draft(definition(workflowId, [{ id: 'w1', kind: 'write', arguments: args }]), actor);

    await expect(
      engine.execute(workflowId, actor, { idempotencyKey: 'k1' }),
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });

    const approval = mintApproval({
      workflowId,
      stepId: 'w1',
      argsDigest: computeArgsDigest(args),
    });
    const first = await engine.execute(workflowId, actor, { approval, idempotencyKey: 'k1' });
    expect(writeCalls).toBe(1);

    const sameKey = await engine.execute(workflowId, actor, { idempotencyKey: 'k1' });
    const differentKey = await engine.execute(workflowId, actor, { idempotencyKey: 'k2' });

    expect(writeCalls).toBe(1);
    expect(sameKey.result).toEqual(first.result);
    expect(differentKey.result).toEqual(first.result);
    expect(sameKey.lastIdempotencyKey).toBe('k1');
  });
});

describe('fail-closed approval verification', () => {
  it('rejects a forged approval signature with APPROVAL_INVALID', async () => {
    const engine = new WorkflowEngine({
      checkpointDir: makeTempDir(),
      approvalSigningKey: KEY,
      handlers: { write: () => ({ applied: true }) },
    });
    const workflowId = 'wf-forged-001';
    const args = { amount: 7 };
    await engine.draft(definition(workflowId, [{ id: 'w1', kind: 'write', arguments: args }]), actor);

    const valid = mintApproval({ workflowId, stepId: 'w1', argsDigest: computeArgsDigest(args) });
    const firstChar = valid.signature.slice(0, 1);
    const forged: ApprovalRecord = {
      ...valid,
      signature: `${firstChar === 'a' ? 'b' : 'a'}${valid.signature.slice(1)}`,
    };

    await expect(engine.execute(workflowId, actor, { approval: forged })).rejects.toMatchObject({
      code: 'APPROVAL_INVALID',
    });
    const checkpoint = engine.getCheckpoint(workflowId);
    expect(checkpoint?.steps[0]?.status).toBe('pending');
    expect(checkpoint?.status).toBe('awaiting_approval');
  });

  it('rejects an approval whose signed args digest no longer matches mutated step arguments', async () => {
    let writeCalls = 0;
    const engine = new WorkflowEngine({
      checkpointDir: makeTempDir(),
      approvalSigningKey: KEY,
      handlers: {
        write: () => {
          writeCalls += 1;
          return { applied: true };
        },
      },
    });
    const workflowId = 'wf-mutated-001';
    const originalArgs = { recipient: 'alice@example.com', amount: 100 };
    await engine.draft(
      definition(workflowId, [{ id: 'charge', kind: 'write', arguments: originalArgs }]),
      actor,
    );

    await expect(engine.execute(workflowId, actor)).rejects.toMatchObject({
      code: 'APPROVAL_REQUIRED',
    });

    const approval = mintApproval({
      workflowId,
      stepId: 'charge',
      argsDigest: computeArgsDigest(originalArgs),
    });

    await engine.reviseStepArguments(workflowId, actor, 'charge', {
      recipient: 'alice@example.com',
      amount: 100_000,
    });

    await expect(engine.execute(workflowId, actor, { approval })).rejects.toMatchObject({
      code: 'APPROVAL_DIGEST_MISMATCH',
    });
    expect(writeCalls).toBe(0);

    const checkpoint = engine.getCheckpoint(workflowId);
    expect(checkpoint?.audit.some((entry) => entry.type === 'arguments_revised')).toBe(true);
    expect(checkpoint?.steps[0]?.status).toBe('pending');
  });

  it('rejects expired approvals with APPROVAL_EXPIRED', async () => {
    const engine = new WorkflowEngine({
      checkpointDir: makeTempDir(),
      approvalSigningKey: KEY,
      handlers: { write: () => ({ applied: true }) },
    });
    const workflowId = 'wf-expired-001';
    const args = { amount: 3 };
    await engine.draft(definition(workflowId, [{ id: 'w1', kind: 'write', arguments: args }]), actor);

    const now = Date.now();
    const expired = signApproval(
      {
        workflowId,
        tenantId: actor.tenantId,
        approvedBy: actor.sub,
        stepId: 'w1',
        argsDigest: computeArgsDigest(args),
        issuedAt: new Date(now - 120_000).toISOString(),
        expiresAt: new Date(now - 60_000).toISOString(),
        jti: 'jti-expired-1',
      },
      KEY,
    );

    await expect(engine.execute(workflowId, actor, { approval: expired })).rejects.toMatchObject({
      code: 'APPROVAL_EXPIRED',
    });
  });

  it('rejects an approval bound to a different approving user with APPROVAL_INVALID', async () => {
    const engine = new WorkflowEngine({
      checkpointDir: makeTempDir(),
      approvalSigningKey: KEY,
      handlers: { write: () => ({ applied: true }) },
    });
    const workflowId = 'wf-wrong-user-001';
    const args = { amount: 4 };
    await engine.draft(definition(workflowId, [{ id: 'w1', kind: 'write', arguments: args }]), actor);

    const wrongUser = mintApproval({
      workflowId,
      stepId: 'w1',
      argsDigest: computeArgsDigest(args),
      approvedBy: 'user-bob',
    });

    await expect(engine.execute(workflowId, actor, { approval: wrongUser })).rejects.toMatchObject({
      code: 'APPROVAL_INVALID',
    });
  });
});

describe('tenant isolation', () => {
  it('denies cross-tenant resume and cross-tenant approvals with TENANT_MISMATCH', async () => {
    const engine = new WorkflowEngine({
      checkpointDir: makeTempDir(),
      approvalSigningKey: KEY,
      handlers: { write: () => ({ applied: true }) },
    });
    const workflowId = 'wf-tenant-001';
    const args = { amount: 55 };
    await engine.draft(definition(workflowId, [{ id: 'w1', kind: 'write', arguments: args }]), actor);

    await expect(
      engine.execute(workflowId, { sub: 'user-alice', tenantId: 'tenant-b' }),
    ).rejects.toMatchObject({ code: 'TENANT_MISMATCH' });

    const foreignApproval = mintApproval({
      workflowId,
      stepId: 'w1',
      argsDigest: computeArgsDigest(args),
      tenantId: 'tenant-b',
    });
    await expect(engine.execute(workflowId, actor, { approval: foreignApproval })).rejects.toMatchObject({
      code: 'TENANT_MISMATCH',
    });

    const checkpoint = engine.getCheckpoint(workflowId);
    expect(checkpoint?.tenantId).toBe('tenant-a');
    expect(checkpoint?.steps[0]?.status).toBe('pending');
  });
});
