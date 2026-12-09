/**
 * QuantOS v3.0 — Signed QuantPrincipal Token Signer & Fail-Closed Verifier
 *
 * Implements RFC 7519 compact JWS (HS256) with constant-time signature comparison,
 * strict fail-closed claim validation (exp, nbf, iat, sub, tenantId, scopes),
 * key-ID (`kid`) rotation support, and Ory Hydra OIDC/JWKS bridge configuration.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { generateUuidV7 } from './events.js';

/**
 * Legacy default issuer for the local HMAC signer / Ory Hydra bridge.
 *
 * @deprecated For interactive user login use Quant ID (QuantMail OIDC), configured via
 * `@quant/core-sdk/quant-id` with an explicit issuer (default
 * `https://id.quantmail.in/oidc`). This Hydra-oriented default is kept unchanged only
 * for backward compatibility of the HS256 token path.
 */
export const DEFAULT_QUANT_ISSUER = 'https://auth.quantrinity.in';
export const DEFAULT_QUANT_AUDIENCE = 'quant-os';
const MIN_SECRET_BYTES = 16;

export type QuantAuthErrorCode =
  | 'WEAK_SECRET'
  | 'MALFORMED_TOKEN'
  | 'UNSUPPORTED_ALGORITHM'
  | 'UNKNOWN_KEY'
  | 'INVALID_SIGNATURE'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_NOT_YET_VALID'
  | 'MISSING_SUB'
  | 'MISSING_TENANT'
  | 'INVALID_ISSUER'
  | 'INVALID_AUDIENCE'
  | 'INVALID_CLAIMS';

export class QuantAuthError extends Error {
  public readonly code: QuantAuthErrorCode;

  constructor(code: QuantAuthErrorCode, message: string) {
    super(message);
    this.name = 'QuantAuthError';
    this.code = code;
  }
}

export interface QuantPrincipal {
  /** Canonical QuantOS user identifier (`quant_user_id`, UUIDv7) */
  readonly sub: string;
  /** Tenant / workspace isolation boundary */
  readonly tenantId: string;
  /** Granted OAuth2 / MCP scopes */
  readonly scopes: readonly string[];
  /** Optional QuantMail identity (`user@quantmail.in`) */
  readonly email?: string;
  /** Optional ATProto decentralized identifier (`did:plc:...` / `did:web:...`) */
  readonly did?: string;
  /** Optional workspace roles */
  readonly roles?: readonly string[];
  /** Token issuer */
  readonly iss: string;
  /** Token audience */
  readonly aud: string | readonly string[];
  /** Issued-at timestamp (Unix seconds) */
  readonly iat: number;
  /** Expiration timestamp (Unix seconds) */
  readonly exp: number;
  /** Optional not-before timestamp (Unix seconds) */
  readonly nbf?: number;
  /** Unique JWT identifier */
  readonly jti: string;
  /** Key ID used to sign the token (bridges Ory Hydra JWKS rotation) */
  readonly kid?: string;
}

export interface SignQuantTokenInput {
  readonly sub: string;
  readonly tenantId: string;
  readonly scopes: readonly string[];
  readonly email?: string;
  readonly did?: string;
  readonly roles?: readonly string[];
  readonly iss?: string;
  readonly aud?: string | readonly string[];
  readonly jti?: string;
  readonly nbf?: number;
}

export interface SignQuantTokenOptions {
  /** Token lifetime in seconds (default: 900 = 15 minutes) */
  readonly ttlSeconds?: number;
  /** Key ID placed in the JWS header for rotation/JWKS bridging */
  readonly kid?: string;
  /** Override current Unix epoch seconds (useful for deterministic testing) */
  readonly nowSeconds?: number;
}

export type KeyResolver = (kid?: string) => string | Buffer | undefined;

export interface VerifyQuantTokenOptions {
  readonly expectedIssuer?: string;
  readonly expectedAudience?: string;
  /** Allowed clock skew in seconds (default: 0 for strict fail-closed checks) */
  readonly clockToleranceSeconds?: number;
  /** Override current Unix epoch seconds (useful for deterministic testing) */
  readonly nowSeconds?: number;
}

export type VerifyQuantTokenResult =
  | { readonly ok: true; readonly principal: QuantPrincipal }
  | { readonly ok: false; readonly error: QuantAuthError };

export interface OryHydraJwksBridgeConfig {
  readonly issuer: string;
  readonly discoveryUrl: string;
  readonly jwksUri: string;
  readonly tokenEndpoint: string;
  readonly introspectionEndpoint: string;
  readonly supportedAlgorithms: readonly ('RS256' | 'ES256' | 'EdDSA')[];
}

interface JwtHeader {
  readonly alg: string;
  readonly typ?: string;
  readonly kid?: string;
}

function toSecretBuffer(secret: string | Buffer): Buffer {
  const buf = Buffer.isBuffer(secret) ? secret : Buffer.from(secret, 'utf8');
  if (buf.byteLength < MIN_SECRET_BYTES) {
    throw new QuantAuthError(
      'WEAK_SECRET',
      `Signing secret must be at least ${MIN_SECRET_BYTES} bytes`,
    );
  }
  return buf;
}

function base64UrlEncode(input: string | Buffer): string {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64url');
}

function base64UrlDecodeToJson(segment: string): unknown {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new QuantAuthError('MALFORMED_TOKEN', 'Token segment contains non-base64url characters');
  }
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    return JSON.parse(raw) as unknown;
  } catch {
    throw new QuantAuthError('MALFORMED_TOKEN', 'Unable to decode token JSON segment');
  }
}

function computeHmacSha256(signingInput: string, secret: Buffer): Buffer {
  return createHmac('sha256', secret).update(signingInput, 'utf8').digest();
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * Sign a QuantPrincipal into a compact HMAC-SHA256 JWT (`header.payload.signature`).
 * Fails closed on weak secrets, missing `sub`/`tenantId`, or invalid TTL.
 */
export function signQuantToken(
  claims: SignQuantTokenInput,
  secret: string | Buffer,
  options: SignQuantTokenOptions = {},
): string {
  const secretBuf = toSecretBuffer(secret);

  if (!isNonEmptyString(claims.sub)) {
    throw new QuantAuthError('MISSING_SUB', 'Cannot sign token without a non-empty sub claim');
  }
  if (!isNonEmptyString(claims.tenantId)) {
    throw new QuantAuthError(
      'MISSING_TENANT',
      'Cannot sign token without a non-empty tenantId claim',
    );
  }
  if (!isStringArray(claims.scopes)) {
    throw new QuantAuthError('INVALID_CLAIMS', 'scopes must be an array of strings');
  }

  const ttlSeconds = options.ttlSeconds ?? 900;
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new QuantAuthError('INVALID_CLAIMS', 'ttlSeconds must be a positive finite number');
  }

  const now = Math.floor(options.nowSeconds ?? Date.now() / 1000);
  const exp = now + Math.floor(ttlSeconds);

  const header: JwtHeader = {
    alg: 'HS256',
    typ: 'JWT',
    ...(options.kid !== undefined ? { kid: options.kid } : {}),
  };

  const payload = {
    sub: claims.sub,
    tenantId: claims.tenantId,
    scopes: [...claims.scopes],
    ...(claims.email !== undefined ? { email: claims.email } : {}),
    ...(claims.did !== undefined ? { did: claims.did } : {}),
    ...(claims.roles !== undefined ? { roles: [...claims.roles] } : {}),
    iss: claims.iss ?? DEFAULT_QUANT_ISSUER,
    aud: claims.aud ?? DEFAULT_QUANT_AUDIENCE,
    iat: now,
    exp,
    ...(claims.nbf !== undefined ? { nbf: claims.nbf } : {}),
    jti: claims.jti ?? generateUuidV7(),
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = base64UrlEncode(computeHmacSha256(signingInput, secretBuf));

  return `${signingInput}.${signature}`;
}

/**
 * Verify a signed QuantPrincipal JWT in strict fail-closed mode.
 * Throws `QuantAuthError` on any malformed token, unsupported alg, invalid signature,
 * expiry, future `nbf`, missing `sub`/`tenantId`, or issuer/audience mismatch.
 */
export function verifyQuantToken(
  token: string,
  secretOrResolver: string | Buffer | KeyResolver,
  options: VerifyQuantTokenOptions = {},
): QuantPrincipal {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new QuantAuthError('MALFORMED_TOKEN', 'Token must be a non-empty string');
  }

  const segments = token.split('.');
  if (segments.length !== 3) {
    throw new QuantAuthError('MALFORMED_TOKEN', 'JWT must contain exactly 3 dot-separated segments');
  }

  const [encodedHeader, encodedPayload, encodedSignature] = segments as [string, string, string];
  if (!encodedHeader || !encodedPayload || !encodedSignature) {
    throw new QuantAuthError('MALFORMED_TOKEN', 'JWT contains an empty segment');
  }

  const rawHeader = base64UrlDecodeToJson(encodedHeader);
  if (typeof rawHeader !== 'object' || rawHeader === null || Array.isArray(rawHeader)) {
    throw new QuantAuthError('MALFORMED_TOKEN', 'JWT header must be a JSON object');
  }
  const header = rawHeader as Record<string, unknown>;

  if (header['alg'] !== 'HS256') {
    throw new QuantAuthError(
      'UNSUPPORTED_ALGORITHM',
      `Unsupported or forbidden JWT alg "${String(header['alg'])}" (only HS256 is accepted by local signer)`,
    );
  }

  const kid = typeof header['kid'] === 'string' ? header['kid'] : undefined;
  const resolvedSecret =
    typeof secretOrResolver === 'function' ? secretOrResolver(kid) : secretOrResolver;

  if (resolvedSecret === undefined) {
    throw new QuantAuthError(
      'UNKNOWN_KEY',
      `No verification key found for kid "${kid ?? '(default)'}"`,
    );
  }

  const secretBuf = toSecretBuffer(resolvedSecret);
  if (!/^[A-Za-z0-9_-]+$/.test(encodedSignature)) {
    throw new QuantAuthError('INVALID_SIGNATURE', 'Signature is not valid base64url');
  }

  const providedSig = Buffer.from(encodedSignature, 'base64url');
  const expectedSig = computeHmacSha256(`${encodedHeader}.${encodedPayload}`, secretBuf);

  if (
    providedSig.byteLength !== expectedSig.byteLength ||
    !timingSafeEqual(providedSig, expectedSig)
  ) {
    throw new QuantAuthError('INVALID_SIGNATURE', 'Token signature verification failed');
  }

  const rawPayload = base64UrlDecodeToJson(encodedPayload);
  if (typeof rawPayload !== 'object' || rawPayload === null || Array.isArray(rawPayload)) {
    throw new QuantAuthError('MALFORMED_TOKEN', 'JWT payload must be a JSON object');
  }
  const payload = rawPayload as Record<string, unknown>;

  const now = Math.floor(options.nowSeconds ?? Date.now() / 1000);
  const skew = Math.max(0, Math.floor(options.clockToleranceSeconds ?? 0));

  const exp = payload['exp'];
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    throw new QuantAuthError('INVALID_CLAIMS', 'Token is missing a valid numeric exp claim');
  }
  if (now >= exp + skew) {
    throw new QuantAuthError('TOKEN_EXPIRED', 'Token has expired');
  }

  const nbf = payload['nbf'];
  if (nbf !== undefined) {
    if (typeof nbf !== 'number' || !Number.isFinite(nbf)) {
      throw new QuantAuthError('INVALID_CLAIMS', 'Token nbf claim must be a finite number');
    }
    if (now + skew < nbf) {
      throw new QuantAuthError('TOKEN_NOT_YET_VALID', 'Token is not yet valid (nbf in future)');
    }
  }

  const iat = payload['iat'];
  if (typeof iat !== 'number' || !Number.isFinite(iat)) {
    throw new QuantAuthError('INVALID_CLAIMS', 'Token is missing a valid numeric iat claim');
  }

  if (!isNonEmptyString(payload['sub'])) {
    throw new QuantAuthError('MISSING_SUB', 'Token is missing required sub claim');
  }
  if (!isNonEmptyString(payload['tenantId'])) {
    throw new QuantAuthError('MISSING_TENANT', 'Token is missing required tenantId claim');
  }
  if (!isStringArray(payload['scopes'])) {
    throw new QuantAuthError('INVALID_CLAIMS', 'Token scopes claim must be a string array');
  }
  if (!isNonEmptyString(payload['iss'])) {
    throw new QuantAuthError('INVALID_ISSUER', 'Token is missing required iss claim');
  }
  if (!isNonEmptyString(payload['jti'])) {
    throw new QuantAuthError('INVALID_CLAIMS', 'Token is missing required jti claim');
  }

  const aud = payload['aud'];
  const validAud = isNonEmptyString(aud) || (isStringArray(aud) && aud.length > 0);
  if (!validAud) {
    throw new QuantAuthError('INVALID_AUDIENCE', 'Token is missing required aud claim');
  }

  if (options.expectedIssuer !== undefined && payload['iss'] !== options.expectedIssuer) {
    throw new QuantAuthError(
      'INVALID_ISSUER',
      `Unexpected issuer "${payload['iss']}"; expected "${options.expectedIssuer}"`,
    );
  }

  if (options.expectedAudience !== undefined) {
    const audList = Array.isArray(aud) ? aud : [aud as string];
    if (!audList.includes(options.expectedAudience)) {
      throw new QuantAuthError(
        'INVALID_AUDIENCE',
        `Token audience does not include "${options.expectedAudience}"`,
      );
    }
  }

  const email = payload['email'];
  if (email !== undefined && !isNonEmptyString(email)) {
    throw new QuantAuthError('INVALID_CLAIMS', 'email claim must be a non-empty string');
  }

  const did = payload['did'];
  if (did !== undefined && !isNonEmptyString(did)) {
    throw new QuantAuthError('INVALID_CLAIMS', 'did claim must be a non-empty string');
  }

  const roles = payload['roles'];
  if (roles !== undefined && !isStringArray(roles)) {
    throw new QuantAuthError('INVALID_CLAIMS', 'roles claim must be a string array');
  }

  const principal: QuantPrincipal = {
    sub: payload['sub'],
    tenantId: payload['tenantId'],
    scopes: Object.freeze([...payload['scopes']]),
    ...(email !== undefined ? { email } : {}),
    ...(did !== undefined ? { did } : {}),
    ...(roles !== undefined ? { roles: Object.freeze([...roles]) } : {}),
    iss: payload['iss'],
    aud: Array.isArray(aud) ? Object.freeze([...aud]) : (aud as string),
    iat,
    exp,
    ...(nbf !== undefined ? { nbf } : {}),
    jti: payload['jti'],
    ...(kid !== undefined ? { kid } : {}),
  };

  return Object.freeze(principal);
}

/**
 * Non-throwing wrapper around `verifyQuantToken` for ergonomic route middleware.
 */
export function verifyQuantTokenSafe(
  token: string,
  secretOrResolver: string | Buffer | KeyResolver,
  options: VerifyQuantTokenOptions = {},
): VerifyQuantTokenResult {
  try {
    return { ok: true, principal: verifyQuantToken(token, secretOrResolver, options) };
  } catch (err) {
    if (err instanceof QuantAuthError) {
      return { ok: false, error: err };
    }
    return {
      ok: false,
      error: new QuantAuthError('MALFORMED_TOKEN', String(err)),
    };
  }
}

/**
 * Derive standard Ory Hydra OIDC discovery & JWKS bridge configuration so services
 * can transition seamlessly from local HMAC tokens to Ory Hydra asymmetric JWKS.
 */
export function createOryHydraJwksBridgeConfig(
  issuerUrl = DEFAULT_QUANT_ISSUER,
  adminUrl = 'http://ory-hydra:4445',
): OryHydraJwksBridgeConfig {
  const cleanIssuer = issuerUrl.replace(/\/+$/, '');
  const cleanAdmin = adminUrl.replace(/\/+$/, '');
  return Object.freeze({
    issuer: cleanIssuer,
    discoveryUrl: `${cleanIssuer}/.well-known/openid-configuration`,
    jwksUri: `${cleanIssuer}/.well-known/jwks.json`,
    tokenEndpoint: `${cleanIssuer}/oauth2/token`,
    introspectionEndpoint: `${cleanAdmin}/admin/oauth2/introspect`,
    supportedAlgorithms: ['RS256', 'ES256', 'EdDSA'] as const,
  });
}
