// ============================================================================
// QuantOS v3.0 — QuantID Token Exchange & Connector Credential Vault
// ============================================================================
//
// SECURITY GUARANTEES (SPEC §4.9):
//   1. EXCHANGE, NOT FORWARDING: a verified QuantID `QuantPrincipal` (HS256 JWT
//      with exp / sub / tenantId / scopes) is exchanged for a short-lived,
//      SINGLE-TOOL-SCOPED grant: scope `ai.tools.<toolName>`, audience
//      `mcp:<serverId>`, TTL clamped to <= 300 seconds, unique `jti`.
//   2. SINGLE USE: grant handles are high-entropy opaque tokens. A consumed
//      handle can never be replayed (`TOKEN_REPLAYED`).
//   3. SERVER-SIDE CREDENTIALS: connector credentials are keyed by
//      `(serverId, tenantId)`, never returned to clients, and never placed in
//      audit events or logs. Only a one-way fingerprint is exposed.
//   4. REDACTION: `redactAuditRecord()` strips `Authorization`, `token`,
//      `secret`, `apiKey`, cookies, and `Bearer ...` values recursively.
//   5. ZERO EXTERNAL RUNTIME DEPENDENCIES: `node:crypto` only.

import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  McpError,
  type ConnectorCredential,
  type ConnectorCredentialSummary,
  type GrantExpectation,
  type QuantPrincipal,
  type SignPrincipalInput,
  type ToolGrant,
} from './types.js';

export const DEFAULT_QUANT_ISSUER = 'https://id.quantmail.in/oidc';
export const DEFAULT_QUANT_AUDIENCE = 'quant-os';
export const MAX_GRANT_TTL_SECONDS = 300;
const MIN_SECRET_BYTES = 16;
const DEFAULT_GRANT_TTL_SECONDS = 120;

// ----------------------------------------------------------------------------
// Scope helpers (mirror @quant/core-sdk mcp.ts hasMatchingScope semantics)
// ----------------------------------------------------------------------------

export function hasMatchingScope(
  grantedScopes: readonly string[],
  requiredScope: string,
): boolean {
  if (requiredScope.length === 0 || grantedScopes.length === 0) return false;
  for (const granted of grantedScopes) {
    if (granted === requiredScope) return true;
    if (granted.endsWith(':*')) {
      const prefix = granted.slice(0, -1);
      if (requiredScope.startsWith(prefix) && requiredScope.length > prefix.length) {
        return true;
      }
    }
  }
  return false;
}

export function findMissingScopes(
  grantedScopes: readonly string[],
  requiredScopes: readonly string[],
): string[] {
  return requiredScopes.filter((req) => !hasMatchingScope(grantedScopes, req));
}

// ----------------------------------------------------------------------------
// Redaction
// ----------------------------------------------------------------------------

const SENSITIVE_KEY_RE =
  /^(?:authorization|proxy-authorization|token|access[_-]?token|refresh[_-]?token|id[_-]?token|secret|client[_-]?secret|api[_-]?key|x-api-key|password|passwd|cookie|set-cookie|credential|credentials|private[_-]?key|grant|grant[_-]?token)$/i;
const BEARER_RE = /(bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi;
const URL_SECRET_RE = /([?&](?:token|access_token|api_key|apikey|secret|key)=)[^&\s#]+/gi;
const REDACTED = '[REDACTED]';
const MAX_REDACT_DEPTH = 12;

function redactValue(value: unknown, depth: number): unknown {
  if (depth > MAX_REDACT_DEPTH) return '[DEPTH_LIMIT]';
  if (typeof value === 'string') {
    return value.replace(BEARER_RE, `$1${REDACTED}`).replace(URL_SECRET_RE, `$1${REDACTED}`);
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY_RE.test(key) ? REDACTED : redactValue(entry, depth + 1);
  }
  return out;
}

/**
 * Recursively strip credentials and bearer/basic values from an audit record.
 * Safe to serialize into SIEM pipelines and HTTP payloads.
 */
export function redactAuditRecord<T>(record: T): T {
  return redactValue(record, 0) as T;
}

// ----------------------------------------------------------------------------
// JWT (HS256) sign/verify — local QuantID issuer bridge for CI + edge tests
// ----------------------------------------------------------------------------

interface JwtHeader {
  readonly alg: string;
  readonly typ: string;
  readonly kid?: string;
}

function secretBuffer(secret: string | Buffer): Buffer {
  const buf = Buffer.isBuffer(secret) ? secret : Buffer.from(secret, 'utf8');
  if (buf.byteLength < MIN_SECRET_BYTES) {
    throw new McpError(
      'CONFIG_ERROR',
      `QuantID signing secret must be at least ${MIN_SECRET_BYTES} bytes`,
    );
  }
  return buf;
}

function b64url(input: string | Buffer): string {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64url');
}

function decodeJsonSegment(segment: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token contains invalid base64url');
  }
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error('not an object');
    }
    return value as Record<string, unknown>;
  } catch {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token payload is not valid JSON');
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * Sign a QuantID principal (HS256 compact JWS). Used by the local QuantID
 * issuer and deterministic CI tests — never by untrusted clients.
 */
export function signPrincipalToken(
  input: SignPrincipalInput,
  secret: string | Buffer,
  options: { readonly nowSeconds?: number; readonly kid?: string } = {},
): string {
  const key = secretBuffer(secret);
  if (!isNonEmptyString(input.sub) || !isNonEmptyString(input.tenantId)) {
    throw new McpError('INVALID_PRINCIPAL', 'Cannot sign principal without sub and tenantId');
  }
  if (!isStringArray(input.scopes)) {
    throw new McpError('INVALID_PRINCIPAL', 'Cannot sign principal with non-array scopes');
  }
  const now = Math.floor(options.nowSeconds ?? Date.now() / 1000);
  const ttl = Math.floor(input.ttlSeconds ?? 900);
  if (!Number.isFinite(ttl) || ttl <= 0) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal ttlSeconds must be positive');
  }

  const header: JwtHeader = {
    alg: 'HS256',
    typ: 'JWT',
    ...(options.kid !== undefined ? { kid: options.kid } : {}),
  };
  const payload: Record<string, unknown> = {
    sub: input.sub,
    tenantId: input.tenantId,
    scopes: [...input.scopes],
    ...(input.email !== undefined ? { email: input.email } : {}),
    ...(input.roles !== undefined ? { roles: [...input.roles] } : {}),
    iss: input.iss ?? DEFAULT_QUANT_ISSUER,
    aud: input.aud ?? DEFAULT_QUANT_AUDIENCE,
    iat: now,
    exp: now + ttl,
    jti: input.jti ?? randomUUID(),
  };

  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signature = b64url(createHmac('sha256', key).update(signingInput, 'utf8').digest());
  return `${signingInput}.${signature}`;
}

export interface VerifyPrincipalOptions {
  readonly expectedIssuer?: string;
  readonly expectedAudience?: string;
  readonly clockToleranceSeconds?: number;
  readonly nowSeconds?: number;
}

/**
 * Strict, fail-closed HS256 principal verification. Any malformed token,
 * bad signature, expiry, future `nbf`, or missing claim throws
 * `INVALID_PRINCIPAL` (spec: invalid/expired token is INVALID_PRINCIPAL).
 */
export function verifyPrincipalToken(
  token: string,
  secret: string | Buffer,
  options: VerifyPrincipalOptions = {},
): QuantPrincipal {
  if (!isNonEmptyString(token)) {
    throw new McpError('INVALID_PRINCIPAL', 'Missing QuantID principal token');
  }
  const segments = token.split('.');
  if (segments.length !== 3) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token must be a compact JWS');
  }
  const [encodedHeader, encodedPayload, encodedSignature] = segments;
  if (!encodedHeader || !encodedPayload || !encodedSignature) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token has an empty segment');
  }

  const header = decodeJsonSegment(encodedHeader);
  if (header['alg'] !== 'HS256') {
    throw new McpError('INVALID_PRINCIPAL', 'Only HS256 principal tokens are accepted');
  }

  const key = secretBuffer(secret);
  const expected = createHmac('sha256', key)
    .update(`${encodedHeader}.${encodedPayload}`, 'utf8')
    .digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(encodedSignature, 'base64url');
  } catch {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token signature is not base64url');
  }
  if (provided.byteLength !== expected.byteLength || !timingSafeEqual(provided, expected)) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token signature verification failed');
  }

  const payload = decodeJsonSegment(encodedPayload);
  const now = Math.floor(options.nowSeconds ?? Date.now() / 1000);
  const skew = Math.max(0, Math.floor(options.clockToleranceSeconds ?? 0));

  const exp = payload['exp'];
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token missing numeric exp');
  }
  if (now >= exp + skew) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token has expired');
  }
  const nbf = payload['nbf'];
  if (typeof nbf === 'number' && now + skew < nbf) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token is not yet valid');
  }
  if (!isNonEmptyString(payload['sub']) || !isNonEmptyString(payload['tenantId'])) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token missing sub or tenantId');
  }
  if (!isStringArray(payload['scopes'])) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token scopes must be a string array');
  }
  if (!isNonEmptyString(payload['iss']) || !isNonEmptyString(payload['jti'])) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token missing iss or jti');
  }
  const aud = payload['aud'];
  if (!isNonEmptyString(aud) && !(isStringArray(aud) && aud.length > 0)) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token missing aud');
  }
  if (options.expectedIssuer !== undefined && payload['iss'] !== options.expectedIssuer) {
    throw new McpError('INVALID_PRINCIPAL', 'Principal token issuer mismatch');
  }
  if (options.expectedAudience !== undefined) {
    const audiences = Array.isArray(aud) ? aud : [aud];
    if (!audiences.includes(options.expectedAudience)) {
      throw new McpError('INVALID_PRINCIPAL', 'Principal token audience mismatch');
    }
  }

  const iat = typeof payload['iat'] === 'number' ? payload['iat'] : now;
  const roles = payload['roles'];
  const principal: QuantPrincipal = {
    sub: payload['sub'],
    tenantId: payload['tenantId'],
    scopes: Object.freeze([...payload['scopes']]),
    ...(typeof payload['email'] === 'string' ? { email: payload['email'] } : {}),
    ...(typeof payload['did'] === 'string' ? { did: payload['did'] } : {}),
    ...(isStringArray(roles) ? { roles: Object.freeze([...roles]) } : {}),
    iss: payload['iss'],
    aud: Array.isArray(aud) ? Object.freeze([...aud]) : String(aud),
    iat,
    exp,
    ...(typeof payload['nbf'] === 'number' ? { nbf: payload['nbf'] } : {}),
    jti: payload['jti'],
    ...(typeof header['kid'] === 'string' ? { kid: header['kid'] } : {}),
  };
  return Object.freeze(principal);
}

// ----------------------------------------------------------------------------
// QuantID principal assertion + grant exchange
// ----------------------------------------------------------------------------

function assertUsablePrincipal(principal: QuantPrincipal, nowSeconds: number): void {
  if (
    principal === null ||
    typeof principal !== 'object' ||
    !isNonEmptyString(principal.sub) ||
    !isNonEmptyString(principal.tenantId) ||
    !isStringArray(principal.scopes) ||
    !isNonEmptyString(principal.jti)
  ) {
    throw new McpError(
      'INVALID_PRINCIPAL',
      'Invalid QuantID principal (sub, tenantId, scopes, jti are required)',
    );
  }
  if (typeof principal.exp !== 'number' || !Number.isFinite(principal.exp)) {
    throw new McpError('INVALID_PRINCIPAL', 'Invalid QuantID principal (exp is required)');
  }
  if (nowSeconds >= principal.exp) {
    throw new McpError('INVALID_PRINCIPAL', 'QuantID principal has expired');
  }
  if (typeof principal.nbf === 'number' && nowSeconds < principal.nbf) {
    throw new McpError('INVALID_PRINCIPAL', 'QuantID principal is not yet valid');
  }
}

export interface QuantIdTokenVaultOptions {
  readonly signingKey: string | Buffer;
  /** Override clock (ms since epoch) for deterministic tests */
  readonly now?: () => number;
  /** Requested grant TTL in seconds (default 120, hard-capped at 300) */
  readonly grantTtlSeconds?: number;
}

interface RetiredGrant {
  readonly jti: string;
  readonly expiresAt: number;
}

/**
 * In-process QuantID exchange + connector credential vault.
 * In production the exchange store is per-quant-mcp instance; grants are
 * single-use and <= 300s, so an in-memory map is the correct security boundary.
 */
export class QuantIdTokenVault {
  private readonly signingKey: Buffer;
  private readonly nowMs: () => number;
  private readonly requestedTtlSeconds: number;
  private readonly activeGrants = new Map<string, ToolGrant>();
  private readonly retiredGrants = new Map<string, RetiredGrant>();
  private readonly credentials = new Map<string, ConnectorCredential>();

  constructor(options: QuantIdTokenVaultOptions) {
    this.signingKey = secretBuffer(options.signingKey);
    this.nowMs = options.now ?? (() => Date.now());
    const requested = Math.floor(options.grantTtlSeconds ?? DEFAULT_GRANT_TTL_SECONDS);
    this.requestedTtlSeconds = Math.max(1, Math.min(requested, MAX_GRANT_TTL_SECONDS));
  }

  private nowSeconds(): number {
    return Math.floor(this.nowMs() / 1000);
  }

  public getApprovalVerificationKey(): Buffer {
    return this.signingKey;
  }

  /** Verify a raw HS256 QuantID token and return the principal. */
  public verify(token: string, options: VerifyPrincipalOptions = {}): QuantPrincipal {
    return verifyPrincipalToken(token, this.signingKey, {
      ...options,
      nowSeconds: options.nowSeconds ?? this.nowSeconds(),
    });
  }

  /** Exchange a verified principal for a single-tool-scoped grant. */
  public exchange(
    principal: QuantPrincipal,
    target: { readonly toolName: string; readonly serverId: string },
  ): ToolGrant {
    const now = this.nowSeconds();
    assertUsablePrincipal(principal, now);
    if (!isNonEmptyString(target.toolName) || !isNonEmptyString(target.serverId)) {
      throw new McpError('INVALID_REQUEST', 'Tool and server are required for grant exchange');
    }

    const remaining = principal.exp - now;
    const ttl = Math.min(this.requestedTtlSeconds, remaining, MAX_GRANT_TTL_SECONDS);
    if (ttl <= 0) {
      throw new McpError('INVALID_PRINCIPAL', 'QuantID principal has no remaining lifetime');
    }

    this.purgeExpiredGrants(now);

    let token = `qgm_${randomBytes(32).toString('base64url')}`;
    while (this.activeGrants.has(token) || this.retiredGrants.has(token)) {
      token = `qgm_${randomBytes(32).toString('base64url')}`;
    }

    const grant: ToolGrant = Object.freeze({
      token,
      jti: randomUUID(),
      sub: principal.sub,
      tenantId: principal.tenantId,
      serverId: target.serverId,
      toolName: target.toolName,
      scope: `ai.tools.${target.toolName}`,
      audience: `mcp:${target.serverId}`,
      issuedAt: now,
      expiresAt: now + ttl,
    });
    this.activeGrants.set(token, grant);
    return grant;
  }

  /** Exchange a raw QuantID token in one step (verify + exchange). */
  public exchangeToken(
    token: string,
    target: { readonly toolName: string; readonly serverId: string },
  ): ToolGrant {
    return this.exchange(this.verify(token), target);
  }

  /**
   * Consume a grant exactly once and bind it to the expected tool/server/
   * tenant/principal. Throws `TOKEN_REPLAYED` on any second use.
   */
  public consume(grantToken: string, expected: GrantExpectation): ToolGrant {
    if (!isNonEmptyString(grantToken)) {
      throw new McpError('INVALID_PRINCIPAL', 'Missing tool grant');
    }
    const grant = this.activeGrants.get(grantToken);
    if (grant === undefined) {
      if (this.retiredGrants.has(grantToken)) {
        throw new McpError('TOKEN_REPLAYED', 'Tool grant has already been consumed');
      }
      throw new McpError('INVALID_PRINCIPAL', 'Unknown or expired tool grant');
    }

    const now = this.nowSeconds();
    if (now >= grant.expiresAt) {
      this.activeGrants.delete(grantToken);
      this.retiredGrants.set(grantToken, { jti: grant.jti, expiresAt: grant.expiresAt });
      throw new McpError('INVALID_PRINCIPAL', 'Tool grant has expired');
    }

    if (grant.tenantId !== expected.tenantId) {
      throw new McpError('TENANT_MISMATCH', 'Tool grant belongs to another tenant');
    }
    if (grant.sub !== expected.sub) {
      throw new McpError('INVALID_PRINCIPAL', 'Tool grant belongs to another principal');
    }
    if (grant.toolName !== expected.toolName || grant.scope !== `ai.tools.${expected.toolName}`) {
      throw new McpError(
        'INSUFFICIENT_SCOPE',
        'Tool grant is scoped to a different tool',
      );
    }
    if (grant.serverId !== expected.serverId || grant.audience !== `mcp:${expected.serverId}`) {
      throw new McpError(
        'INSUFFICIENT_SCOPE',
        'Tool grant audience does not match the target connector',
      );
    }

    // Single use: retire the handle before returning it.
    this.activeGrants.delete(grantToken);
    this.retiredGrants.set(grantToken, { jti: grant.jti, expiresAt: grant.expiresAt });
    return grant;
  }

  /** Number of live (unconsumed, unexpired) grants — for health/metrics only. */
  public activeGrantCount(): number {
    this.purgeExpiredGrants(this.nowSeconds());
    return this.activeGrants.size;
  }

  private purgeExpiredGrants(now: number): void {
    for (const [token, grant] of this.activeGrants) {
      if (now >= grant.expiresAt) {
        this.activeGrants.delete(token);
        this.retiredGrants.set(token, { jti: grant.jti, expiresAt: grant.expiresAt });
      }
    }
    for (const [token, retired] of this.retiredGrants) {
      if (now >= retired.expiresAt) this.retiredGrants.delete(token);
    }
  }

  // --------------------------------------------------------------------------
  // Server-side connector credential store — NEVER exposed to clients
  // --------------------------------------------------------------------------

  private static credentialKey(serverId: string, tenantId: string): string {
    return `${serverId}\u0000${tenantId}`;
  }

  public registerConnectorCredential(
    serverId: string,
    tenantId: string,
    secretOrCredential: string | ConnectorCredential,
  ): ConnectorCredentialSummary {
    if (!isNonEmptyString(serverId) || !isNonEmptyString(tenantId)) {
      throw new McpError('CONFIG_ERROR', 'serverId and tenantId are required');
    }

    let headerName = 'authorization';
    let headerValue: string;
    if (typeof secretOrCredential === 'string') {
      if (secretOrCredential.trim().length === 0) {
        throw new McpError('CONFIG_ERROR', 'Connector credential must not be empty');
      }
      headerValue = /^bearer\s+/i.test(secretOrCredential)
        ? secretOrCredential
        : `Bearer ${secretOrCredential}`;
    } else {
      if (!isNonEmptyString(secretOrCredential.headerValue)) {
        throw new McpError('CONFIG_ERROR', 'Connector credential must not be empty');
      }
      headerName = isNonEmptyString(secretOrCredential.headerName)
        ? secretOrCredential.headerName
        : 'authorization';
      headerValue = secretOrCredential.headerValue;
    }

    const credential: ConnectorCredential = Object.freeze({ headerName, headerValue });
    this.credentials.set(QuantIdTokenVault.credentialKey(serverId, tenantId), credential);
    return this.credentialSummary(serverId, tenantId);
  }

  public hasConnectorCredential(serverId: string, tenantId: string): boolean {
    return this.credentials.has(QuantIdTokenVault.credentialKey(serverId, tenantId));
  }

  /**
   * INTERNAL: consumed by the HTTP transport only. The returned object is never
   * serialized into responses, audit events, or logs.
   */
  public getConnectorCredential(serverId: string, tenantId: string): ConnectorCredential {
    const credential = this.credentials.get(QuantIdTokenVault.credentialKey(serverId, tenantId));
    if (credential === undefined) {
      throw new McpError(
        'CREDENTIAL_NOT_FOUND',
        'No connector credential is registered for this tenant',
      );
    }
    return credential;
  }

  /** Non-secret summary (fingerprint only) safe for health/ops surfaces. */
  public credentialSummary(serverId: string, tenantId: string): ConnectorCredentialSummary {
    const credential = this.credentials.get(QuantIdTokenVault.credentialKey(serverId, tenantId));
    if (credential === undefined) {
      throw new McpError(
        'CREDENTIAL_NOT_FOUND',
        'No connector credential is registered for this tenant',
      );
    }
    const fingerprint = createHash('sha256')
      .update(credential.headerValue, 'utf8')
      .digest('hex')
      .slice(0, 12);
    return Object.freeze({
      serverId,
      tenantId,
      headerName: credential.headerName,
      fingerprint,
    });
  }
}
