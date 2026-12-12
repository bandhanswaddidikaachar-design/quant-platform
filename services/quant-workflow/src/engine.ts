import { randomUUID } from 'node:crypto';
import {
  canonicalJson,
  computeArgsDigest,
  computeDefinitionHash,
  verifyApproval,
  type ApprovalRecord,
} from './approval.js';
import { CheckpointStore } from './checkpoint-store.js';
import {
  WorkflowError,
  isRegisteredStepKind,
  registeredStepKinds,
  type NormalizedWorkflowDefinition,
  type NormalizedWorkflowStep,
  type WorkflowActor,
  type WorkflowAuditType,
  type WorkflowCheckpoint,
  type WorkflowDefinition,
  type WorkflowStepKind,
  type WorkflowStepState,
} from './types.js';

const WORKFLOW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@-]{2,127}$/;
const STEP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

const APPROVAL_GATED_STEP_KINDS: readonly WorkflowStepKind[] = Object.freeze(['approve', 'write']);

function requiresApproval(kind: WorkflowStepKind): boolean {
  return APPROVAL_GATED_STEP_KINDS.includes(kind);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertActor(actor: WorkflowActor): void {
  if (
    !actor ||
    typeof actor !== 'object' ||
    typeof actor.sub !== 'string' ||
    actor.sub.trim().length === 0 ||
    typeof actor.tenantId !== 'string' ||
    actor.tenantId.trim().length === 0
  ) {
    throw new WorkflowError(
      'INVALID_ACTOR',
      'A workflow actor requires a non-empty sub and tenantId',
    );
  }
}

export interface StepExecutionContext {
  readonly workflowId: string;
  readonly tenantId: string;
  readonly stepId: string;
  readonly stepIndex: number;
  readonly kind: WorkflowStepKind;
  readonly args: Readonly<Record<string, unknown>>;
  readonly actor: string;
}

export type StepHandler = (context: StepExecutionContext) => unknown | Promise<unknown>;

export interface WorkflowHandlers {
  readonly read?: StepHandler;
  readonly transform?: StepHandler;
  readonly approve?: StepHandler;
  readonly write?: StepHandler;
}

export interface WorkflowEngineOptions {
  readonly checkpointDir: string;
  readonly approvalSigningKey: string;
  readonly handlers?: WorkflowHandlers;
  readonly now?: () => number;
  readonly approvalClockSkewMs?: number;
}

export interface ExecuteOptions {
  readonly approval?: ApprovalRecord;
  readonly approvals?: readonly ApprovalRecord[];
  readonly idempotencyKey?: string;
}

export class WorkflowEngine {
  private readonly store: CheckpointStore;
  private readonly signingKey: string;
  private readonly handlers: WorkflowHandlers;
  private readonly now: () => number;
  private readonly approvalClockSkewMs: number;
  private readonly workflowLocks = new Map<string, Promise<void>>();

  public constructor(options: WorkflowEngineOptions) {
    if (!options || typeof options !== 'object') {
      throw new WorkflowError('INVALID_CONFIGURATION', 'WorkflowEngine options are required');
    }
    if (typeof options.approvalSigningKey !== 'string' || options.approvalSigningKey.length < 16) {
      throw new WorkflowError(
        'INVALID_CONFIGURATION',
        'approvalSigningKey must be at least 16 characters of HMAC key material',
      );
    }
    if (options.now !== undefined && typeof options.now !== 'function') {
      throw new WorkflowError('INVALID_CONFIGURATION', 'now must be a function returning epoch milliseconds');
    }
    if (
      options.approvalClockSkewMs !== undefined &&
      (!Number.isFinite(options.approvalClockSkewMs) || options.approvalClockSkewMs < 0)
    ) {
      throw new WorkflowError('INVALID_CONFIGURATION', 'approvalClockSkewMs must be a non-negative number');
    }

    this.handlers = this.validateHandlers(options.handlers ?? {});
    this.signingKey = options.approvalSigningKey;
    this.now = options.now ?? (() => Date.now());
    this.approvalClockSkewMs = options.approvalClockSkewMs ?? 5_000;
    this.store = new CheckpointStore(options.checkpointDir);
  }

  public get checkpointDirectory(): string {
    return this.store.getDirectory();
  }

  public get registeredStepKinds(): readonly WorkflowStepKind[] {
    return registeredStepKinds;
  }

  public async draft(definition: WorkflowDefinition, actor: WorkflowActor): Promise<WorkflowCheckpoint> {
    assertActor(actor);
    if (!definition || typeof definition !== 'object') {
      throw new WorkflowError('INVALID_DEFINITION', 'Workflow definition is required');
    }
    if (typeof definition.name !== 'string' || definition.name.trim().length === 0) {
      throw new WorkflowError('INVALID_DEFINITION', 'Workflow definition name is required');
    }
    if (!Array.isArray(definition.steps) || definition.steps.length === 0) {
      throw new WorkflowError('INVALID_DEFINITION', 'Workflow definition requires at least one step');
    }

    const workflowId = definition.workflowId ?? randomUUID();
    if (typeof workflowId !== 'string' || !WORKFLOW_ID_RE.test(workflowId)) {
      throw new WorkflowError(
        'INVALID_DEFINITION',
        `workflowId "${String(workflowId)}" must match ${WORKFLOW_ID_RE.source}`,
      );
    }
    if (this.store.has(workflowId)) {
      throw new WorkflowError('WORKFLOW_EXISTS', `Workflow "${workflowId}" already exists`, {
        workflowId,
      });
    }

    const seenStepIds = new Set<string>();
    const steps: NormalizedWorkflowStep[] = [];
    definition.steps.forEach((rawStep, index) => {
      if (!rawStep || typeof rawStep !== 'object') {
        throw new WorkflowError('INVALID_DEFINITION', `Step at index ${index} is not an object`);
      }
      if (typeof rawStep.id !== 'string' || !STEP_ID_RE.test(rawStep.id)) {
        throw new WorkflowError(
          'INVALID_DEFINITION',
          `Step at index ${index} has an invalid id "${String(rawStep.id)}"`,
        );
      }
      if (seenStepIds.has(rawStep.id)) {
        throw new WorkflowError('DUPLICATE_STEP_ID', `Duplicate step id "${rawStep.id}"`, {
          stepId: rawStep.id,
        });
      }
      seenStepIds.add(rawStep.id);
      if (!isRegisteredStepKind(rawStep.kind)) {
        throw new WorkflowError(
          'UNSUPPORTED_STEP_KIND',
          `Step "${rawStep.id}" uses unsupported step kind "${String(rawStep.kind)}"; allowed kinds are ${registeredStepKinds.join(', ')}`,
          { stepId: rawStep.id, kind: String(rawStep.kind) },
        );
      }
      steps.push({
        id: rawStep.id,
        kind: rawStep.kind,
        arguments: this.normalizeArguments(rawStep.arguments, `Step "${rawStep.id}" arguments`),
      });
    });

    const definitionHash = computeDefinitionHash({ workflowId, name: definition.name, steps });
    const normalizedDefinition: NormalizedWorkflowDefinition = {
      workflowId,
      name: definition.name,
      steps,
      definitionHash,
    };

    const nowIso = this.isoNow();
    const firstStep = steps[0];
    const checkpoint: WorkflowCheckpoint = {
      version: 1,
      workflowId,
      tenantId: actor.tenantId,
      createdAt: nowIso,
      updatedAt: nowIso,
      status: firstStep && requiresApproval(firstStep.kind) ? 'awaiting_approval' : 'draft',
      definition: normalizedDefinition,
      steps: steps.map((step, index) => this.pendingStepState(step, index)),
      audit: [],
      usedApprovalJtis: [],
      currentStepIndex: 0,
    };

    this.appendAudit(checkpoint, 'workflow_drafted', actor.sub, `name=${definition.name}`);
    this.commit(checkpoint);
    return structuredClone(checkpoint);
  }

  private async withWorkflowLock<T>(workflowId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.workflowLocks.get(workflowId) ?? Promise.resolve();
    let releaseLock!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const chained = previous.then(() => current);
    this.workflowLocks.set(workflowId, chained);
    await previous;
    try {
      return await fn();
    } finally {
      releaseLock();
      if (this.workflowLocks.get(workflowId) === chained) {
        this.workflowLocks.delete(workflowId);
      }
    }
  }

  public async execute(
    workflowId: string,
    actor: WorkflowActor,
    options: ExecuteOptions = {},
  ): Promise<WorkflowCheckpoint> {
    return this.withWorkflowLock(workflowId, () => this.executeLocked(workflowId, actor, options));
  }

  private async executeLocked(
    workflowId: string,
    actor: WorkflowActor,
    options: ExecuteOptions = {},
  ): Promise<WorkflowCheckpoint> {
    assertActor(actor);
    const checkpoint = this.store.load(workflowId);
    if (!checkpoint) {
      throw new WorkflowError('WORKFLOW_NOT_FOUND', `Workflow "${workflowId}" was not found`, {
        workflowId,
      });
    }
    if (checkpoint.tenantId !== actor.tenantId) {
      throw new WorkflowError(
        'TENANT_MISMATCH',
        `Workflow "${workflowId}" belongs to tenant "${checkpoint.tenantId}", not "${actor.tenantId}"`,
        { workflowId, tenantId: checkpoint.tenantId },
      );
    }
    this.assertCheckpointIntegrity(checkpoint);

    if (checkpoint.status === 'completed') {
      return structuredClone(checkpoint);
    }
    if (checkpoint.status === 'failed') {
      throw new WorkflowError(
        'WORKFLOW_NOT_EXECUTABLE',
        `Workflow "${workflowId}" is in a failed terminal state`,
        { workflowId, code: checkpoint.error?.code },
      );
    }

    const approvals: ApprovalRecord[] = [];
    if (options.approval) {
      approvals.push(options.approval);
    }
    if (options.approvals) {
      approvals.push(...options.approvals);
    }

    this.appendAudit(
      checkpoint,
      'execute_requested',
      actor.sub,
      options.idempotencyKey ? `idempotencyKey=${options.idempotencyKey}` : undefined,
    );

    for (let index = checkpoint.currentStepIndex; index < checkpoint.definition.steps.length; index += 1) {
      const step = checkpoint.definition.steps[index];
      const stepState = checkpoint.steps[index];
      if (!step || !stepState) {
        throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint step/definition alignment is corrupt', {
          workflowId,
          index,
        });
      }
      if (stepState.status === 'completed') {
        continue;
      }

      const argsDigest = computeArgsDigest(step.arguments);
      if (stepState.argsDigest !== argsDigest) {
        throw new WorkflowError('CHECKPOINT_CORRUPT', `Step "${step.id}" args digest is corrupt`, {
          workflowId,
          stepId: step.id,
        });
      }

      let approvalJti: string | undefined;
      if (requiresApproval(step.kind)) {
        const approval = approvals.find((candidate) => candidate.stepId === step.id);
        if (!approval) {
          checkpoint.status = 'awaiting_approval';
          this.appendAudit(
            checkpoint,
            'approval_required',
            actor.sub,
            `Step "${step.id}" (${step.kind}) requires a signed approval`,
            step.id,
          );
          this.commit(checkpoint);
          throw new WorkflowError(
            'APPROVAL_REQUIRED',
            `Step "${step.id}" (${step.kind}) requires an explicit signed approval`,
            { workflowId, stepId: step.id },
          );
        }

        const verdict = verifyApproval({
          record: approval,
          signingKey: this.signingKey,
          workflowId: checkpoint.workflowId,
          tenantId: checkpoint.tenantId,
          stepId: step.id,
          argsDigest,
          approvedBy: actor.sub,
          nowMs: this.now(),
          skewMs: this.approvalClockSkewMs,
          usedJtis: checkpoint.usedApprovalJtis,
        });

        if (!verdict.ok) {
          checkpoint.status = 'awaiting_approval';
          this.appendAudit(
            checkpoint,
            'approval_rejected',
            actor.sub,
            `${verdict.code}: ${verdict.reason}`,
            step.id,
            approval.jti,
          );
          this.commit(checkpoint);
          throw new WorkflowError(verdict.code, verdict.reason, {
            workflowId,
            stepId: step.id,
            approvalJti: approval.jti,
          });
        }

        approvalJti = verdict.record.jti;
        checkpoint.usedApprovalJtis.push(approvalJti);
        this.appendAudit(
          checkpoint,
          'approval_consumed',
          actor.sub,
          `jti=${approvalJti}`,
          step.id,
          approvalJti,
        );
        checkpoint.status = 'running';
        this.commit(checkpoint);
      } else {
        checkpoint.status = 'running';
      }

      const handler = this.resolveHandler(step.kind);
      this.appendAudit(checkpoint, 'step_started', actor.sub, undefined, step.id);

      let result: unknown;
      try {
        result = await handler({
          workflowId: checkpoint.workflowId,
          tenantId: checkpoint.tenantId,
          stepId: step.id,
          stepIndex: index,
          kind: step.kind,
          args: step.arguments,
          actor: actor.sub,
        });
      } catch (error) {
        const rawMsg = messageOf(error);
        const sanitized = rawMsg
          .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9_]{10,}|Bearer\s+[A-Za-z0-9._-]{8,})\b/gi, '[REDACTED_SECRET]')
          .slice(0, 240);
        checkpoint.status = 'failed';
        checkpoint.error = { code: 'HANDLER_FAILED', message: sanitized };
        this.appendAudit(checkpoint, 'workflow_failed', actor.sub, sanitized, step.id);
        this.commit(checkpoint);
        throw new WorkflowError('HANDLER_FAILED', `Step "${step.id}" handler failed: ${sanitized}`, {
          workflowId,
          stepId: step.id,
        });
      }

      stepState.status = 'completed';
      stepState.result = result;
      stepState.completedAt = this.isoNow();
      if (approvalJti !== undefined) {
        stepState.approvalJti = approvalJti;
      }
      checkpoint.currentStepIndex = index + 1;
      checkpoint.status = 'running';
      this.appendAudit(checkpoint, 'step_completed', actor.sub, undefined, step.id);
      this.commit(checkpoint);
    }

    const lastStep = checkpoint.steps[checkpoint.steps.length - 1];
    checkpoint.status = 'completed';
    checkpoint.result = lastStep ? lastStep.result : {};
    checkpoint.lastIdempotencyKey = options.idempotencyKey;
    checkpoint.error = undefined;
    this.appendAudit(
      checkpoint,
      'workflow_completed',
      actor.sub,
      options.idempotencyKey ? `idempotencyKey=${options.idempotencyKey}` : undefined,
    );
    this.commit(checkpoint);
    return structuredClone(checkpoint);
  }

  public async resume(
    workflowId: string,
    actor: WorkflowActor,
    options: ExecuteOptions = {},
  ): Promise<WorkflowCheckpoint> {
    return this.execute(workflowId, actor, options);
  }

  public async reviseStepArguments(
    workflowId: string,
    actor: WorkflowActor,
    stepId: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<WorkflowCheckpoint> {
    assertActor(actor);
    const checkpoint = this.store.load(workflowId);
    if (!checkpoint) {
      throw new WorkflowError('WORKFLOW_NOT_FOUND', `Workflow "${workflowId}" was not found`, {
        workflowId,
      });
    }
    if (checkpoint.tenantId !== actor.tenantId) {
      throw new WorkflowError(
        'TENANT_MISMATCH',
        `Workflow "${workflowId}" belongs to tenant "${checkpoint.tenantId}", not "${actor.tenantId}"`,
        { workflowId, tenantId: checkpoint.tenantId },
      );
    }
    this.assertCheckpointIntegrity(checkpoint);
    if (checkpoint.status !== 'draft' && checkpoint.status !== 'awaiting_approval') {
      throw new WorkflowError(
        'WORKFLOW_NOT_EDITABLE',
        `Workflow "${workflowId}" cannot be edited while status is "${checkpoint.status}"`,
        { workflowId, status: checkpoint.status },
      );
    }

    const index = checkpoint.definition.steps.findIndex((step) => step.id === stepId);
    const step = checkpoint.definition.steps[index];
    const stepState = checkpoint.steps[index];
    if (!step || !stepState) {
      throw new WorkflowError('STEP_NOT_FOUND', `Step "${stepId}" does not exist`, {
        workflowId,
        stepId,
      });
    }
    if (stepState.status === 'completed') {
      throw new WorkflowError('WORKFLOW_NOT_EDITABLE', `Step "${stepId}" is already completed`, {
        workflowId,
        stepId,
      });
    }

    const normalizedArguments = this.normalizeArguments(args, `Step "${stepId}" arguments`);
    step.arguments = normalizedArguments;
    stepState.argsDigest = computeArgsDigest(normalizedArguments);
    checkpoint.definition.definitionHash = computeDefinitionHash(checkpoint.definition);
    this.appendAudit(
      checkpoint,
      'arguments_revised',
      actor.sub,
      `step=${stepId} argsDigest=${stepState.argsDigest}`,
      stepId,
    );
    this.commit(checkpoint);
    return structuredClone(checkpoint);
  }

  public getCheckpoint(workflowId: string, actor?: WorkflowActor): WorkflowCheckpoint | null {
    const checkpoint = this.store.load(workflowId);
    if (!checkpoint) {
      return null;
    }
    if (actor !== undefined && checkpoint.tenantId !== actor.tenantId) {
      throw new WorkflowError(
        'TENANT_MISMATCH',
        `Workflow "${workflowId}" does not belong to tenant "${actor.tenantId}"`,
        { workflowId },
      );
    }
    this.assertCheckpointIntegrity(checkpoint);
    return structuredClone(checkpoint);
  }

  public listCheckpoints(actor?: WorkflowActor): WorkflowCheckpoint[] {
    return this.store
      .list()
      .filter((checkpoint) => actor === undefined || checkpoint.tenantId === actor.tenantId)
      .map((checkpoint) => {
        this.assertCheckpointIntegrity(checkpoint);
        return structuredClone(checkpoint);
      });
  }

  private validateHandlers(input: WorkflowHandlers): WorkflowHandlers {
    const handlers: Record<string, StepHandler> = {};
    for (const [kind, handler] of Object.entries(input)) {
      if (!isRegisteredStepKind(kind)) {
        throw new WorkflowError(
          'UNSUPPORTED_STEP_KIND',
          `Handler "${kind}" is not a registered workflow step kind; allowed kinds are ${registeredStepKinds.join(', ')}`,
          { kind },
        );
      }
      if (typeof handler !== 'function') {
        throw new WorkflowError('INVALID_CONFIGURATION', `Handler "${kind}" must be a function`, {
          kind,
        });
      }
      handlers[kind] = handler as StepHandler;
    }
    return handlers as WorkflowHandlers;
  }

  private resolveHandler(kind: WorkflowStepKind): StepHandler {
    const registered = this.handlers[kind];
    if (registered) {
      return registered;
    }
    if (kind === 'write') {
      throw new WorkflowError(
        'HANDLER_MISSING',
        'Write steps require an explicit write handler; refusing to execute an unbound write',
        { kind },
      );
    }
    return (context) => ({
      stepId: context.stepId,
      kind: context.kind,
      arguments: context.args,
    });
  }

  private normalizeArguments(args: unknown, label: string): Record<string, unknown> {
    if (args === undefined) {
      return {};
    }
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      throw new WorkflowError('INVALID_DEFINITION', `${label} must be a plain JSON object`);
    }
    try {
      canonicalJson(args);
    } catch (error) {
      throw new WorkflowError(
        'INVALID_DEFINITION',
        `${label} is not JSON-canonicalizable: ${messageOf(error)}`,
      );
    }
    return structuredClone(args) as Record<string, unknown>;
  }

  private pendingStepState(step: NormalizedWorkflowStep, index: number): WorkflowStepState {
    return {
      stepId: step.id,
      stepIndex: index,
      kind: step.kind,
      status: 'pending',
      argsDigest: computeArgsDigest(step.arguments),
    };
  }

  private assertCheckpointIntegrity(checkpoint: WorkflowCheckpoint): void {
    const definition = checkpoint.definition;
    if (!definition || definition.workflowId !== checkpoint.workflowId) {
      throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint definition is not bound to its workflow', {
        workflowId: checkpoint.workflowId,
      });
    }
    if (definition.steps.length !== checkpoint.steps.length) {
      throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint definition and step states diverge', {
        workflowId: checkpoint.workflowId,
      });
    }
    if (definition.definitionHash !== computeDefinitionHash(definition)) {
      throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint definition hash mismatch', {
        workflowId: checkpoint.workflowId,
      });
    }
    if (checkpoint.currentStepIndex > definition.steps.length) {
      throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint currentStepIndex is out of range', {
        workflowId: checkpoint.workflowId,
      });
    }
    for (let index = 0; index < definition.steps.length; index += 1) {
      const step = definition.steps[index];
      const stepState = checkpoint.steps[index];
      if (!step || !stepState) {
        throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint step state is missing', {
          workflowId: checkpoint.workflowId,
          index,
        });
      }
      if (stepState.stepId !== step.id || stepState.kind !== step.kind || stepState.stepIndex !== index) {
        throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint step identity mismatch', {
          workflowId: checkpoint.workflowId,
          stepId: step.id,
        });
      }
      if (stepState.argsDigest !== computeArgsDigest(step.arguments)) {
        throw new WorkflowError('CHECKPOINT_CORRUPT', 'Checkpoint step args digest mismatch', {
          workflowId: checkpoint.workflowId,
          stepId: step.id,
        });
      }
    }
  }

  private appendAudit(
    checkpoint: WorkflowCheckpoint,
    type: WorkflowAuditType,
    actor?: string,
    detail?: string,
    stepId?: string,
    approvalJti?: string,
  ): void {
    checkpoint.audit.push({
      sequence: checkpoint.audit.length + 1,
      at: this.isoNow(),
      type,
      ...(actor === undefined ? {} : { actor }),
      ...(detail === undefined ? {} : { detail }),
      ...(stepId === undefined ? {} : { stepId }),
      ...(approvalJti === undefined ? {} : { approvalJti }),
    });
  }

  private commit(checkpoint: WorkflowCheckpoint): void {
    checkpoint.updatedAt = this.isoNow();
    this.store.save(checkpoint);
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString();
  }
}
