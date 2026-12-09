/**
 * Quant ID (QuantMail OIDC) — typed error surface.
 *
 * Every failure raised by this module is a {@link QuantIdError}. OAuth 2.0 / OIDC
 * protocol errors keep their canonical `error` code (`invalid_grant`, `invalid_client`,
 * `invalid_scope`, ...) so callers can branch on the wire value; transport and
 * library-level failures use lowercase internal codes (`network_error`, `issuer_mismatch`,
 * `invalid_signature`, ...).
 */

export interface QuantIdErrorOptions {
  /** HTTP status code that produced the error, when available. */
  readonly status?: number;
  /** Human readable description (`error_description` on the wire). */
  readonly description?: string;
  /** `error_uri` on the wire, when provided by the authorization server. */
  readonly uri?: string;
  /** Raw decoded response body, kept for diagnostics (never contains secrets by contract). */
  readonly body?: unknown;
  /** Underlying cause for transport / crypto failures. */
  readonly cause?: unknown;
}

/**
 * Typed error for all Quant ID operations. `code` is the OAuth error code when the
 * authorization server returned one, otherwise a stable internal code.
 */
export class QuantIdError extends Error {
  public readonly code: string;
  public readonly status: number | undefined;
  public readonly description: string | undefined;
  public readonly uri: string | undefined;
  public readonly body: unknown;

  constructor(code: string, message: string, options: QuantIdErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'QuantIdError';
    this.code = code;
    this.status = options.status;
    this.description = options.description;
    this.uri = options.uri;
    this.body = options.body;
  }
}

/** Parse a JSON body, returning `undefined` instead of throwing on malformed input. */
export function parseJsonSafe(text: string): unknown {
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Convert an OAuth 2.0 error response (RFC 6749 §5.2) or a non-JSON HTTP failure
 * into a {@link QuantIdError}. The wire `error` code is preserved verbatim.
 */
export function parseOAuthError(status: number, body: unknown): QuantIdError {
  const record =
    body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const wireError = record['error'];
  const code =
    typeof wireError === 'string' && wireError.length > 0 ? wireError : 'http_error';
  const description =
    typeof record['error_description'] === 'string'
      ? record['error_description']
      : `Authorization server responded with HTTP ${status}`;
  const uri = typeof record['error_uri'] === 'string' ? record['error_uri'] : undefined;
  return new QuantIdError(code, description, { status, description, uri, body });
}
