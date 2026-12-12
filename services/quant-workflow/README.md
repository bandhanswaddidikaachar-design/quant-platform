# @quant/quant-workflow

QuantOS v3.0 durable, approval-gated workflow engine implementing the `openclaw/lobster`
draft -> approve -> execute pattern (SPEC §4.9 / PLAN §3.2 C2).

Pure Node 24 TypeScript with **zero runtime dependencies**. Only `node:crypto`, `node:fs`,
and `node:path` are used at runtime.

## Security posture

- **No shell step types exist.** The engine has one closed step-kind registry:

  ```ts
  export const registeredStepKinds = ['read', 'transform', 'approve', 'write'] as const;
  ```

  `'shell'`, `'exec'`, `'bash'`, `'powershell'`, `'spawn'`, and `'script'` are not
  registered anywhere. A definition containing any unsupported kind fails closed at
  `draft()` with `UNSUPPORTED_STEP_KIND`, and an attempt to register a handler under a
  non-registered kind throws in the constructor. Omission is the control: there is no
  enablement flag and no code path that could run a shell step.
- **Writes and explicit approvals are gated.** Every `write` (and `approve`) step requires
  a cryptographic HMAC-SHA256 `ApprovalRecord` bound to `workflowId`, `tenantId`,
  `approvedBy`, `stepId`, `argsDigest` (canonical SHA-256 of the step arguments), the
  approval window (`issuedAt`/`expiresAt`), and a single-use `jti`.
- **Fail-closed denials.** Changed arguments produce `APPROVAL_DIGEST_MISMATCH`; forged or
  tampered signatures, wrong workflow/step/user bindings produce `APPROVAL_INVALID`;
  expired records produce `APPROVAL_EXPIRED`; visible cross-tenant attempts produce
  `TENANT_MISMATCH`; a reused `jti` produces `APPROVAL_REPLAYED`; a missing approval
  produces `APPROVAL_REQUIRED` and leaves the workflow at `awaiting_approval` without
  invoking the write handler.
- **Replay-safe execution.** A gated approval's `jti` is committed to disk before the
  handler runs, so a crash after side effects cannot reuse the same approval.
- **Idempotent completion.** `execute()` / `resume()` return the recorded checkpoint when
  the workflow is already `completed`, and completed steps are never re-invoked.

## Lifecycle

```ts
const engine = new WorkflowEngine({
  checkpointDir: '/var/lib/quant/workflows',
  approvalSigningKey: process.env.QUANT_WORKFLOW_HMAC_KEY!, // >= 16 chars
  handlers: { read: loadInvoice, write: settleInvoice },
  now: () => Date.now(),
});

const drafted = await engine.draft(
  {
    workflowId: 'wf-001',
    name: 'invoice-settlement',
    steps: [
      { id: 'load', kind: 'read', arguments: { invoiceId: 'inv-42' } },
      { id: 'settle', kind: 'write', arguments: { invoiceId: 'inv-42', amount: 1250 } },
    ],
  },
  { sub: 'user-alice', tenantId: 'tenant-a' },
);

await engine.execute('wf-001', actor); // runs `load`, then throws APPROVAL_REQUIRED

const approval = signApproval(
  {
    workflowId: 'wf-001',
    tenantId: 'tenant-a',
    approvedBy: 'user-alice',
    stepId: 'settle',
    argsDigest: computeArgsDigest({ invoiceId: 'inv-42', amount: 1250 }),
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    jti: 'jti-001',
  },
  process.env.QUANT_WORKFLOW_HMAC_KEY!,
);

const completed = await engine.execute('wf-001', actor, {
  approval,
  idempotencyKey: 'settlement-2026-001',
});
```

## Durability and crash recovery

Each checkpoint is written atomically: a unique temp file in `checkpointDir`, `fsync`, then
rename onto `workflow-<sha256(workflowId)>.json`. A checkpoint contains the normalized
definition, per-step states and results, the audit trail, consumed approval JTIs, and the
definition hash. A brand-new `WorkflowEngine` pointed at the same directory resumes at
`currentStepIndex`, skips every completed step, and requires approval only for gated steps
that have not yet run.

The engine verifies the definition hash and every step argument digest on load, so manual
checkpoint edits fail closed with `CHECKPOINT_CORRUPT`.

## API

- `draft(definition, actor)` — validates the definition, persists the initial checkpoint,
  and returns it. Initial status is `awaiting_approval` when the first step is gated.
- `execute(workflowId, actor, options)` — runs pending steps in order. `options` accepts
  `approval`, `approvals`, and `idempotencyKey`.
- `resume(workflowId, actor, options)` — alias for `execute`, intended for process restart.
- `reviseStepArguments(workflowId, actor, stepId, args)` — allowed only while `draft` or
  `awaiting_approval`; re-signs the definition hash and step digest, which invalidates any
  approval issued for the previous arguments.
- `getCheckpoint(workflowId)` / `listCheckpoints()` — integrity-checked, defensive copies.
- `signApproval(payload, key)`, `verifyApproval(input)`, `computeArgsDigest(args)`,
  `computeDefinitionHash(definition)`.

`WorkflowError` carries a stable `code` (`APPROVAL_REQUIRED`, `APPROVAL_INVALID`,
`APPROVAL_EXPIRED`, `APPROVAL_DIGEST_MISMATCH`, `APPROVAL_REPLAYED`, `TENANT_MISMATCH`,
`UNSUPPORTED_STEP_KIND`, `CHECKPOINT_CORRUPT`, `HANDLER_FAILED`, and related).

## Handler contract

Handlers receive `{ workflowId, tenantId, stepId, stepIndex, kind, args, actor }` and may
return a value synchronously or as a promise. The result is committed to the step
checkpoint. `write` steps require an explicit handler; omitting it fails closed with
`HANDLER_MISSING` rather than silently skipping the mutation. `read`, `transform`, and
`approve` default to a pure context-echo handler when no handler is supplied.

## Tests

`tests/quant-workflow.test.ts` proves the C2 exit gates: shell-kind rejection, end-to-end
approval flow and audit trail, crash/resume without re-running completed steps, idempotent
re-execution, unapproved-write denial, forged-signature denial, mutated-argument denial,
expiry and wrong-user denial, and cross-tenant denial.

```bash
vitest run
tsc --noEmit
tsc
```

## License

MIT.
