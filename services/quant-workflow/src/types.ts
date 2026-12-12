export const registeredStepKinds = ['read', 'transform', 'approve', 'write'] as const;

export type WorkflowStepKind = (typeof registeredStepKinds)[number];

export function isRegisteredStepKind(kind: unknown): kind is WorkflowStepKind {
  return typeof kind === 'string' && (registeredStepKinds as readonly string[]).includes(kind);
}

export type WorkflowStatus =
  | 'draft'
  | 'awaiting_approval'
  | 'running'
  | 'completed'
  | 'failed';

export type WorkflowStepStatus = 'pending' | 'completed';

export interface WorkflowStepDefinition {
  readonly id: string;
  readonly kind: WorkflowStepKind;
  readonly arguments?: Record<string, unknown>;
}

export interface WorkflowDefinition {
  readonly workflowId?: string;
  readonly name: string;
  readonly steps: readonly WorkflowStepDefinition[];
}

export interface NormalizedWorkflowStep {
  id: string;
  kind: WorkflowStepKind;
  arguments: Record<string, unknown>;
}

export interface NormalizedWorkflowDefinition {
  workflowId: string;
  name: string;
  steps: NormalizedWorkflowStep[];
  definitionHash: string;
}

export interface WorkflowStepState {
  stepId: string;
  stepIndex: number;
  kind: WorkflowStepKind;
  status: WorkflowStepStatus;
  argsDigest: string;
  result?: unknown;
  completedAt?: string;
  approvalJti?: string;
}

export type WorkflowAuditType =
  | 'workflow_drafted'
  | 'execute_requested'
  | 'step_started'
  | 'step_completed'
  | 'approval_required'
  | 'approval_rejected'
  | 'approval_consumed'
  | 'arguments_revised'
  | 'workflow_completed'
  | 'workflow_failed';

export interface WorkflowAuditEntry {
  sequence: number;
  at: string;
  type: WorkflowAuditType;
  actor?: string;
  stepId?: string;
  approvalJti?: string;
  detail?: string;
}

export interface WorkflowCheckpoint {
  version: 1;
  workflowId: string;
  tenantId: string;
  createdAt: string;
  updatedAt: string;
  status: WorkflowStatus;
  definition: NormalizedWorkflowDefinition;
  steps: WorkflowStepState[];
  audit: WorkflowAuditEntry[];
  usedApprovalJtis: string[];
  currentStepIndex: number;
  lastIdempotencyKey?: string;
  result?: unknown;
  error?: { code: string; message: string };
}

export interface WorkflowActor {
  readonly sub: string;
  readonly tenantId: string;
}

export type WorkflowErrorCode =
  | 'INVALID_CONFIGURATION'
  | 'INVALID_ACTOR'
  | 'INVALID_DEFINITION'
  | 'UNSUPPORTED_STEP_KIND'
  | 'DUPLICATE_STEP_ID'
  | 'STEP_NOT_FOUND'
  | 'WORKFLOW_EXISTS'
  | 'WORKFLOW_NOT_FOUND'
  | 'WORKFLOW_NOT_EDITABLE'
  | 'WORKFLOW_NOT_EXECUTABLE'
  | 'TENANT_MISMATCH'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_INVALID'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_DIGEST_MISMATCH'
  | 'APPROVAL_REPLAYED'
  | 'HANDLER_MISSING'
  | 'HANDLER_FAILED'
  | 'CHECKPOINT_CORRUPT'
  | 'CHECKPOINT_WRITE_FAILED';

export class WorkflowError extends Error {
  public readonly code: WorkflowErrorCode;
  public readonly details: Readonly<Record<string, unknown>>;

  public constructor(
    code: WorkflowErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'WorkflowError';
    this.code = code;
    this.details = Object.freeze({ ...details });
    Object.setPrototypeOf(this, WorkflowError.prototype);
  }
}

export function isWorkflowError(value: unknown): value is WorkflowError {
  return value instanceof WorkflowError;
}
