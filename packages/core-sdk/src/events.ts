/**
 * QuantOS v3.0 — Canonical NATS JetStream CloudEvent Envelope
 *
 * Implements CloudEvents v1.0 over NATS JetStream using strict canonical subjects:
 *   `quant.<app>.<entity>.<action>`
 * with RFC 9562 UUIDv7 event identifiers (`UNIQUE(event_id)` idempotency contract).
 */

import { randomBytes } from 'node:crypto';

const SEGMENT_RE = /^[a-z][a-z0-9-]{0,47}$/;
const SUBJECT_RE = /^quant\.([a-z][a-z0-9-]{0,47})\.([a-z][a-z0-9-]{0,47})\.([a-z][a-z0-9-]{0,47})$/;
const ISO_8601_UTC_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export interface QuantCloudEvent<T = unknown> {
  readonly specversion: '1.0';
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: 'application/json';
  readonly tenantId: string;
  readonly actorId?: string;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly idempotencyKey: string;
  readonly data: T;
}

export interface CreateCloudEventInput<T> {
  readonly app: string;
  readonly entity: string;
  readonly action: string;
  readonly tenantId: string;
  readonly data: T;
  readonly id?: string;
  readonly source?: string;
  readonly time?: string | Date;
  readonly actorId?: string;
  readonly correlationId?: string;
  readonly causationId?: string;
  readonly idempotencyKey?: string;
}

export interface ParsedNatsSubject {
  readonly app: string;
  readonly entity: string;
  readonly action: string;
}

export interface CloudEventValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

export class QuantEventValidationError extends Error {
  public readonly errors: readonly string[];

  constructor(errors: readonly string[]) {
    super(`Invalid QuantCloudEvent: ${errors.join('; ')}`);
    this.name = 'QuantEventValidationError';
    this.errors = errors;
  }
}

/**
 * Generate a time-ordered RFC 9562 UUIDv7 string for monotonic JetStream event IDs.
 */
export function generateUuidV7(timestampMs = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs < 0) {
    throw new RangeError('timestampMs must be a non-negative finite integer');
  }
  const ts = BigInt(Math.floor(timestampMs));
  const bytes = randomBytes(16);

  // 48-bit big-endian Unix timestamp in milliseconds
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  // Version 7 (0111)
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  // RFC 9562 variant (10xx)
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function assertSegment(label: string, value: string): string {
  if (typeof value !== 'string' || !SEGMENT_RE.test(value)) {
    throw new QuantEventValidationError([
      `Subject segment "${label}" must match ${SEGMENT_RE.source}, received "${String(value)}"`,
    ]);
  }
  return value;
}

/**
 * Build a strict canonical NATS JetStream subject: `quant.<app>.<entity>.<action>`.
 * Rejects uppercase letters, spaces, dots, and NATS wildcard characters (`*`, `>`).
 */
export function buildNatsSubject(app: string, entity: string, action: string): string {
  const cleanApp = assertSegment('app', app);
  const cleanEntity = assertSegment('entity', entity);
  const cleanAction = assertSegment('action', action);
  return `quant.${cleanApp}.${cleanEntity}.${cleanAction}`;
}

/**
 * Parse a canonical QuantOS NATS subject into `{ app, entity, action }`.
 */
export function parseNatsSubject(subject: string): ParsedNatsSubject {
  if (typeof subject !== 'string') {
    throw new QuantEventValidationError(['Subject must be a string']);
  }
  const match = SUBJECT_RE.exec(subject);
  if (!match || !match[1] || !match[2] || !match[3]) {
    throw new QuantEventValidationError([
      `Subject "${subject}" does not match canonical format quant.<app>.<entity>.<action>`,
    ]);
  }
  return {
    app: match[1],
    entity: match[2],
    action: match[3],
  };
}

/**
 * Create a validated, immutable QuantOS CloudEvent v1.0 envelope ready for NATS JetStream.
 */
export function createCloudEvent<T>(input: CreateCloudEventInput<T>): QuantCloudEvent<T> {
  const subject = buildNatsSubject(input.app, input.entity, input.action);
  const id = input.id ?? generateUuidV7();
  const time =
    input.time instanceof Date
      ? input.time.toISOString()
      : (input.time ?? new Date().toISOString());
  const source = input.source ?? `urn:quantos:${input.app}`;
  const correlationId = input.correlationId ?? generateUuidV7();
  const idempotencyKey = input.idempotencyKey ?? id;

  const event: QuantCloudEvent<T> = {
    specversion: '1.0',
    id,
    source,
    type: subject,
    subject,
    time,
    datacontenttype: 'application/json',
    tenantId: input.tenantId,
    ...(input.actorId !== undefined ? { actorId: input.actorId } : {}),
    correlationId,
    ...(input.causationId !== undefined ? { causationId: input.causationId } : {}),
    idempotencyKey,
    data: input.data,
  };

  assertValidCloudEvent(event);
  return Object.freeze(event);
}

/**
 * Strictly validate an unknown payload against the canonical QuantCloudEvent contract.
 */
export function validateCloudEvent(event: unknown): CloudEventValidationResult {
  const errors: string[] = [];

  if (typeof event !== 'object' || event === null || Array.isArray(event)) {
    return { valid: false, errors: ['Event must be a non-null JSON object'] };
  }

  const record = event as Record<string, unknown>;

  if (record['specversion'] !== '1.0') {
    errors.push('specversion must be "1.0"');
  }
  if (typeof record['id'] !== 'string' || record['id'].trim().length === 0) {
    errors.push('id must be a non-empty string');
  }
  if (typeof record['source'] !== 'string' || record['source'].trim().length === 0) {
    errors.push('source must be a non-empty string');
  }
  if (typeof record['subject'] !== 'string' || !SUBJECT_RE.test(record['subject'])) {
    errors.push('subject must match canonical quant.<app>.<entity>.<action>');
  }
  if (typeof record['type'] !== 'string' || !SUBJECT_RE.test(record['type'])) {
    errors.push('type must match canonical quant.<app>.<entity>.<action>');
  }
  if (
    typeof record['subject'] === 'string' &&
    typeof record['type'] === 'string' &&
    record['subject'] !== record['type']
  ) {
    errors.push('type and subject must match for canonical JetStream routing');
  }
  if (
    typeof record['time'] !== 'string' ||
    !ISO_8601_UTC_RE.test(record['time']) ||
    Number.isNaN(Date.parse(record['time']))
  ) {
    errors.push('time must be a valid ISO-8601 timestamp');
  }
  if (record['datacontenttype'] !== 'application/json') {
    errors.push('datacontenttype must be "application/json"');
  }
  if (typeof record['tenantId'] !== 'string' || record['tenantId'].trim().length === 0) {
    errors.push('tenantId must be a non-empty string');
  }
  if (
    record['actorId'] !== undefined &&
    (typeof record['actorId'] !== 'string' || record['actorId'].trim().length === 0)
  ) {
    errors.push('actorId, when provided, must be a non-empty string');
  }
  if (typeof record['correlationId'] !== 'string' || record['correlationId'].trim().length === 0) {
    errors.push('correlationId must be a non-empty string');
  }
  if (
    record['causationId'] !== undefined &&
    (typeof record['causationId'] !== 'string' || record['causationId'].trim().length === 0)
  ) {
    errors.push('causationId, when provided, must be a non-empty string');
  }
  if (
    typeof record['idempotencyKey'] !== 'string' ||
    record['idempotencyKey'].trim().length === 0
  ) {
    errors.push('idempotencyKey must be a non-empty string');
  }
  if (!Object.prototype.hasOwnProperty.call(record, 'data') || record['data'] === undefined) {
    errors.push('data payload is required and cannot be undefined');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Type-narrowing assertion that throws `QuantEventValidationError` on any violation.
 */
export function assertValidCloudEvent<T = unknown>(
  event: unknown,
): asserts event is QuantCloudEvent<T> {
  const result = validateCloudEvent(event);
  if (!result.valid) {
    throw new QuantEventValidationError(result.errors);
  }
}
