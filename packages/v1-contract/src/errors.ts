/**
 * QuantOS /v1 error envelope (SPEC section 4.1) + vendor-error redaction.
 *
 * `SafeError` is the ONLY error shape that may cross the gateway boundary.
 * Vendor response bodies, provider keys, stack traces and header dumps are
 * never echoed to clients: `redactVendorError` classifies the raw vendor
 * failure into a typed code and emits neutral, client-safe text. The raw
 * detail is meant to stay in server-side logs, not in this envelope.
 */

/** Client-visible codes from SPEC section 4.1. */
export const PUBLIC_ERROR_CODES = [
  'TENANT_BUDGET_EXCEEDED',
  'MODEL_NOT_ENTITLED',
  'UPSTREAM_UNAVAILABLE',
  'TOOL_TIMEOUT',
  'POLICY_DENIED',
  'INVALID_REQUEST',
] as const;

export type PublicErrorCode = (typeof PUBLIC_ERROR_CODES)[number];

/** Extra codes normalizers emit internally; they fold into PUBLIC codes. */
export const INTERNAL_ERROR_CODES = [
  'INVALID_DIALECT',
  'UNSUPPORTED_PART',
  'CONTEXT_OVERFLOW',
] as const;

export type InternalErrorCode = (typeof INTERNAL_ERROR_CODES)[number];

export type ErrorCode = PublicErrorCode | InternalErrorCode;

/**
 * The single error object delivered to callers. Every field is either a fixed
 * enum-like token, a server-generated id, or neutral fixed prose — never a
 * vendor body.
 */
export interface SafeError {
  readonly code: ErrorCode;
  /** Client-facing, always neutral. Contains no vendor text. */
  readonly message: string;
  /** Server request/correlation id. */
  readonly requestId: string;
  readonly retryable: boolean;
  /** Present only when a failure is itself a server fault (500-class). */
  readonly status?: number;
}

const CLIENT_MESSAGE_BY_CODE: Readonly<Record<ErrorCode, string>> = {
  TENANT_BUDGET_EXCEEDED: 'The tenant budget for this period has been exhausted.',
  MODEL_NOT_ENTITLED: 'This tenant is not entitled to the requested model.',
  UPSTREAM_UNAVAILABLE: 'The upstream model provider is temporarily unavailable.',
  TOOL_TIMEOUT: 'A tool call exceeded its allowed execution time.',
  POLICY_DENIED: 'The request was denied by a routing policy.',
  INVALID_REQUEST: 'The request could not be processed as submitted.',
  INVALID_DIALECT: 'The requested dialect is not supported.',
  UNSUPPORTED_PART: 'The request contains a content part that is not supported.',
  CONTEXT_OVERFLOW: 'The prompt plus requested output exceeds the context window.',
};

/** SPEC section 4.1: internal normalization codes map onto public wire codes. */
const PUBLIC_CODE_BY_CODE: Readonly<Record<ErrorCode, PublicErrorCode>> = {
  TENANT_BUDGET_EXCEEDED: 'TENANT_BUDGET_EXCEEDED',
  MODEL_NOT_ENTITLED: 'MODEL_NOT_ENTITLED',
  UPSTREAM_UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  TOOL_TIMEOUT: 'TOOL_TIMEOUT',
  POLICY_DENIED: 'POLICY_DENIED',
  INVALID_REQUEST: 'INVALID_REQUEST',
  INVALID_DIALECT: 'INVALID_REQUEST',
  UNSUPPORTED_PART: 'INVALID_REQUEST',
  CONTEXT_OVERFLOW: 'INVALID_REQUEST',
};

const RETRYABLE_BY_CODE: Readonly<Record<ErrorCode, boolean>> = {
  TENANT_BUDGET_EXCEEDED: false,
  MODEL_NOT_ENTITLED: false,
  UPSTREAM_UNAVAILABLE: true,
  TOOL_TIMEOUT: true,
  POLICY_DENIED: false,
  INVALID_REQUEST: false,
  INVALID_DIALECT: false,
  UNSUPPORTED_PART: false,
  CONTEXT_OVERFLOW: false,
};

const STATUS_BY_CODE: Readonly<Record<ErrorCode, number>> = {
  TENANT_BUDGET_EXCEEDED: 402,
  MODEL_NOT_ENTITLED: 403,
  UPSTREAM_UNAVAILABLE: 503,
  TOOL_TIMEOUT: 504,
  POLICY_DENIED: 403,
  INVALID_REQUEST: 400,
  INVALID_DIALECT: 400,
  UNSUPPORTED_PART: 422,
  CONTEXT_OVERFLOW: 400,
};

/** Fixed, client-safe message for a code (never derived from vendor text). */
export function safeMessageFor(code: ErrorCode): string {
  return CLIENT_MESSAGE_BY_CODE[code];
}

/** Map any internal normalization code to the SPEC section 4.1 public code. */
export function publicCodeFor(code: ErrorCode): PublicErrorCode {
  return PUBLIC_CODE_BY_CODE[code];
}

/** HTTP status the gateway should return for a code. */
export function statusFor(code: ErrorCode): number {
  return STATUS_BY_CODE[code];
}

/** Whether a caller may safely retry after this code. */
export function isRetryable(code: ErrorCode): boolean {
  return RETRYABLE_BY_CODE[code];
}

export function createSafeError(
  code: ErrorCode,
  requestId: string,
  statusOverride?: number,
): SafeError {
  const status = statusOverride ?? statusFor(code);
  return {
    code,
    message: CLIENT_MESSAGE_BY_CODE[code],
    requestId,
    retryable: RETRYABLE_BY_CODE[code],
    status,
  };
}

const INVALID_DIALECT_RE = /dialect|unsupported (?:api|endpoint|format)/i;
const UNSUPPORTED_PART_RE =
  /content (?:part|type)|unsupported (?:content|media|modality)|image_url|input_audio|multimodal/i;
const CONTEXT_OVERFLOW_RE =
  /context (?:length|window)|too many tokens|maximum context|token limit|input is too long|exceeds? .*tokens/i;
const BUDGET_RE = /quota|billing|budget|credit|insufficient_quota|payment required/i;
const POLICY_RE = /policy|safety|moderation|blocked by|disallowed|content filter/i;
const TOOL_TIMEOUT_RE = /tool .*(?:timeout|timed out)|function call .*timeout/i;
const AUTH_RE = /unauthorized|forbidden|invalid api key|authentication/i;

function classifyVendorError(status: number | undefined, text: string): ErrorCode {
  if (status === 402 || BUDGET_RE.test(text)) return 'TENANT_BUDGET_EXCEEDED';
  if (status === 401) return 'MODEL_NOT_ENTITLED';
  if (status === 403) return POLICY_RE.test(text) ? 'POLICY_DENIED' : 'MODEL_NOT_ENTITLED';
  if (TOOL_TIMEOUT_RE.test(text)) return 'TOOL_TIMEOUT';
  if (CONTEXT_OVERFLOW_RE.test(text)) return 'CONTEXT_OVERFLOW';
  if (UNSUPPORTED_PART_RE.test(text)) return 'UNSUPPORTED_PART';
  if (INVALID_DIALECT_RE.test(text)) return 'INVALID_DIALECT';
  if (status === 400 || status === 422) return 'INVALID_REQUEST';
  if (AUTH_RE.test(text)) return 'UPSTREAM_UNAVAILABLE';
  // 429 rate-limit, 5xx, gateway timeouts and unknown vendor faults are all
  // transient from the caller's point of view.
  return 'UPSTREAM_UNAVAILABLE';
}

function describeVendorError(raw: unknown): { status?: number; text: string } {
  if (raw === null || raw === undefined) return { text: '' };
  if (typeof raw === 'string') return { status: undefined, text: raw };
  if (typeof raw === 'number') return { status: raw, text: '' };
  if (typeof raw !== 'object') return { text: '' };

  const record = raw as Record<string, unknown>;
  const statusCandidate = record['status'] ?? record['statusCode'] ?? record['code'];
  const status =
    typeof statusCandidate === 'number'
      ? statusCandidate
      : typeof statusCandidate === 'string' && /^\d+$/.test(statusCandidate)
        ? Number(statusCandidate)
        : undefined;

  const textParts: string[] = [];
  const message = record['message'];
  if (typeof message === 'string') textParts.push(message);
  const error = record['error'];
  if (typeof error === 'string') textParts.push(error);
  if (error !== null && typeof error === 'object') {
    const nested = error as Record<string, unknown>;
    if (typeof nested['message'] === 'string') textParts.push(nested['message']);
    if (typeof nested['type'] === 'string') textParts.push(nested['type']);
    if (typeof nested['code'] === 'string') textParts.push(nested['code']);
  }
  return { status, text: textParts.join(' ') };
}

/**
 * Convert an arbitrary vendor failure into a client-safe envelope. Guarantees:
 *  - the raw vendor body/key is never copied into any returned field;
 *  - only a typed `code`, fixed prose `message`, `requestId`, `retryable` and
 *    HTTP `status` are returned.
 * Callers may log the raw error server-side but MUST return only this object.
 */
export function redactVendorError(rawVendorError: unknown, requestId: string): SafeError {
  const { status, text } = describeVendorError(rawVendorError);
  const code = classifyVendorError(status, text);
  return createSafeError(code, requestId);
}
