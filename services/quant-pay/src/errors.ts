// ============================================================================
// QuantPay — Typed Domain Errors (fail-closed HTTP & ledger error surface)
// ============================================================================

export type QuantPayErrorCode =
  | 'INVALID_AMOUNT'
  | 'INVALID_ACCOUNT'
  | 'INVALID_BUCKET'
  | 'INVALID_PARTIES'
  | 'INVALID_COMMISSION_RATE'
  | 'INVALID_UTC_DAY'
  | 'INVALID_OVERAGE_LIMIT'
  | 'INVALID_PAYOUT_METHOD'
  | 'INVALID_SIGNATURE'
  | 'INVALID_REQUEST'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'UNBALANCED_TRANSACTION'
  | 'OUT_OF_CREDITS'
  | 'OVERAGE_DISABLED'
  | 'OVERAGE_LIMIT_EXCEEDED'
  | 'BALANCE_INVARIANT_VIOLATED'
  | 'RESERVATION_NOT_FOUND'
  | 'RESERVATION_EXPIRED'
  | 'RESERVATION_NOT_OPEN'
  | 'RESERVATION_ALREADY_SETTLED'
  | 'WITHDRAWAL_EXCEEDS_EARNED'
  | 'WITHDRAWAL_LIMIT_EXCEEDED'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_ERROR';

export class QuantPayError extends Error {
  readonly statusCode: number;
  readonly code: QuantPayErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    message: string,
    statusCode: number,
    code: QuantPayErrorCode,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'QuantPayError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details ? Object.freeze({ ...details }) : undefined;
  }
}

export function createPayError(
  message: string,
  statusCode: number,
  code: QuantPayErrorCode,
  details?: Record<string, unknown>,
): QuantPayError {
  return new QuantPayError(message, statusCode, code, details);
}
