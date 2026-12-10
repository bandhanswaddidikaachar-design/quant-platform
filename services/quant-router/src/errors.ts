// ============================================================================
// QuantRouter — Typed Domain & Proxy Errors
// ============================================================================

export type QuantRouterErrorCode =
  | 'INVALID_REQUEST'
  | 'MISSING_MASTER_KEY'
  | 'INVALID_MASTER_KEY'
  | 'INVALID_PROVIDER'
  | 'CREDENTIAL_NOT_FOUND'
  | 'DECRYPTION_FAILED'
  | 'UNKNOWN_MODEL'
  | 'NO_AVAILABLE_ACCOUNT'
  | 'OUT_OF_CREDITS'
  | 'UPSTREAM_ERROR'
  | 'UPSTREAM_RATE_LIMITED';

export class QuantRouterError extends Error {
  readonly statusCode: number;
  readonly code: QuantRouterErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    message: string,
    statusCode: number,
    code: QuantRouterErrorCode,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'QuantRouterError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details ? Object.freeze({ ...details }) : undefined;
  }
}

export function createRouterError(
  message: string,
  statusCode: number,
  code: QuantRouterErrorCode,
  details?: Record<string, unknown>,
): QuantRouterError {
  return new QuantRouterError(message, statusCode, code, details);
}
