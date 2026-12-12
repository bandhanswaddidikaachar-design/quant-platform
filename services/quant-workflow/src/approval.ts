import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { WorkflowStepDefinition } from './types.js';

const APPROVAL_DOMAIN = 'quant.workflow.approval.v1';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const HEX_SIGNATURE_RE = /^[0-9a-f]{64}$/i;

export interface ApprovalPayload {
  readonly workflowId: string;
  readonly tenantId: string;
  readonly approvedBy: string;
  readonly stepId: string;
  readonly argsDigest: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly jti: string;
}

export interface ApprovalRecord extends ApprovalPayload {
  readonly signature: string;
}

export type ApprovalRejectionCode =
  | 'APPROVAL_INVALID'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_DIGEST_MISMATCH'
  | 'TENANT_MISMATCH'
  | 'APPROVAL_REPLAYED';

export type ApprovalVerdict =
  | { readonly ok: true; readonly record: ApprovalRecord }
  | { readonly ok: false; readonly code: ApprovalRejectionCode; readonly reason: string };

export interface VerifyApprovalInput {
  readonly record: ApprovalRecord;
  readonly signingKey: string;
  readonly workflowId: string;
  readonly tenantId: string;
  readonly stepId: string;
  readonly argsDigest: string;
  readonly approvedBy: string;
  readonly nowMs: number;
  readonly skewMs?: number;
  readonly usedJtis?: readonly string[];
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function canonicalJson(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  switch (typeof value) {
    case 'boolean':
    case 'string':
      return JSON.stringify(value);
    case 'number': {
      if (!Number.isFinite(value)) {
        throw new Error('Non-finite numbers are not canonicalizable');
      }
      return JSON.stringify(value);
    }
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort();
      const entries = keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
      return `{${entries.join(',')}}`;
    }
    default:
      throw new Error(`Values of type "${typeof value}" are not canonicalizable`);
  }
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function computeArgsDigest(args: Readonly<Record<string, unknown>> | undefined): string {
  return sha256Hex(canonicalJson(args ?? {}));
}

export function computeDefinitionHash(definition: {
  readonly workflowId: string;
  readonly name: string;
  readonly steps: readonly WorkflowStepDefinition[];
}): string {
  const steps = definition.steps.map((step) => ({
    id: step.id,
    kind: step.kind,
    arguments: step.arguments ?? {},
  }));
  return sha256Hex(
    canonicalJson({
      workflowId: definition.workflowId,
      name: definition.name,
      steps,
    }),
  );
}

function approvalSigningInput(payload: ApprovalPayload): string {
  return `${APPROVAL_DOMAIN}\n${canonicalJson({
    workflowId: payload.workflowId,
    tenantId: payload.tenantId,
    approvedBy: payload.approvedBy,
    stepId: payload.stepId,
    argsDigest: payload.argsDigest,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    jti: payload.jti,
  })}`;
}

export function computeApprovalSignature(payload: ApprovalPayload, signingKey: string): string {
  if (!isNonEmptyString(signingKey)) {
    throw new Error('Approval signing key must be a non-empty string');
  }
  return createHmac('sha256', signingKey)
    .update(approvalSigningInput(payload), 'utf8')
    .digest('hex');
}

export function signApproval(payload: ApprovalPayload, signingKey: string): ApprovalRecord {
  return Object.freeze({
    ...payload,
    signature: computeApprovalSignature(payload, signingKey),
  });
}

export function verifyApprovalSignature(record: ApprovalRecord, signingKey: string): boolean {
  if (!isNonEmptyString(signingKey) || !HEX_SIGNATURE_RE.test(record.signature)) {
    return false;
  }
  const expected = Buffer.from(computeApprovalSignature(record, signingKey), 'hex');
  const provided = Buffer.from(record.signature, 'hex');
  if (expected.length !== provided.length) {
    return false;
  }
  return timingSafeEqual(expected, provided);
}

export function verifyApproval(input: VerifyApprovalInput): ApprovalVerdict {
  const { record } = input;
  const invalid = (reason: string): ApprovalVerdict => ({
    ok: false,
    code: 'APPROVAL_INVALID',
    reason,
  });

  if (!record || typeof record !== 'object') {
    return invalid('Approval record is missing');
  }
  for (const field of [
    'workflowId',
    'tenantId',
    'approvedBy',
    'stepId',
    'argsDigest',
    'issuedAt',
    'expiresAt',
    'jti',
    'signature',
  ] as const) {
    if (!isNonEmptyString(record[field])) {
      return invalid(`Approval record field "${field}" is missing or malformed`);
    }
  }
  if (!SHA256_HEX_RE.test(record.argsDigest)) {
    return invalid('Approval record argsDigest must be a lowercase SHA-256 hex digest');
  }

  const issuedMs = Date.parse(record.issuedAt);
  const expiresMs = Date.parse(record.expiresAt);
  if (Number.isNaN(issuedMs) || Number.isNaN(expiresMs)) {
    return invalid('Approval record contains an invalid timestamp');
  }
  if (expiresMs <= issuedMs) {
    return invalid('Approval record expiresAt must be later than issuedAt');
  }

  const skewMs = input.skewMs ?? 5_000;
  if (issuedMs > input.nowMs + skewMs) {
    return invalid('Approval record issuedAt cannot be in the future');
  }

  if (!verifyApprovalSignature(record, input.signingKey)) {
    return invalid('Approval signature is missing, forged, or was signed with an unknown key');
  }

  if (record.tenantId !== input.tenantId) {
    return {
      ok: false,
      code: 'TENANT_MISMATCH',
      reason: `Approval tenant "${record.tenantId}" cannot authorize tenant "${input.tenantId}"`,
    };
  }

  if (record.workflowId !== input.workflowId) {
    return invalid('Approval is bound to a different workflow');
  }

  if (record.approvedBy !== input.approvedBy) {
    return invalid(
      `Approval approvedBy "${record.approvedBy}" does not match the executing actor "${input.approvedBy}"`,
    );
  }

  if (record.stepId !== input.stepId) {
    return invalid('Approval is bound to a different step');
  }

  if (input.nowMs >= expiresMs) {
    return {
      ok: false,
      code: 'APPROVAL_EXPIRED',
      reason: `Approval "${record.jti}" expired at ${record.expiresAt}`,
    };
  }

  if (record.argsDigest !== input.argsDigest) {
    return {
      ok: false,
      code: 'APPROVAL_DIGEST_MISMATCH',
      reason: 'Step arguments do not match the args digest bound by the approval',
    };
  }

  if (input.usedJtis && input.usedJtis.includes(record.jti)) {
    return {
      ok: false,
      code: 'APPROVAL_REPLAYED',
      reason: `Approval "${record.jti}" has already been consumed`,
    };
  }

  return { ok: true, record };
}
