/**
 * Quant ID — ES256 JWS verification against the provider JWKS.
 *
 * Quant ID signs with ES256 only (EC P-256, `kid` = JWK thumbprint). JOSE serialises
 * ECDSA as raw `r || s` (IEEE P1363), which is exactly the format WebCrypto's
 * `subtle.verify` expects — so no DER conversion is required. Algorithms other than
 * `ES256` (including `none` and every `HS*`) are rejected before any key lookup.
 *
 * JWKS are cached with a TTL. An unknown `kid` triggers at most one refetch per
 * `refetchMinIntervalMs` window (rate-limited so a forged `kid` cannot hammer the
 * provider).
 */

import { discover, normalizeIssuer } from './discovery.js';
import { QuantIdError, parseJsonSafe, parseOAuthError } from './errors.js';
import { base64UrlToBytes, bytesToUtf8String, utf8ToBytes } from './encoding.js';
import { resolveFetch } from './http.js';
import { getQuantIdCrypto } from './webcrypto.js';
import type { QuantIdFetch, QuantIdJwk, QuantIdProviderMetadata } from './types.js';

/** Verified claims. Quant ID provides `sub`, `email`, `email_verified`, `name`, `preferred_username`. */
export interface QuantIdClaims {
  readonly iss: string;
  readonly sub: string;
  readonly aud: string | readonly string[];
  readonly exp: number;
  readonly iat: number;
  readonly nbf?: number;
  readonly nonce?: string;
  readonly email?: string;
  readonly email_verified?: boolean;
  readonly name?: string;
  readonly preferred_username?: string;
  readonly scope?: string;
  readonly [key: string]: unknown;
}

export interface JwksVerifierOptions {
  /** Injectable fetch (defaults to the platform global). */
  readonly fetch?: QuantIdFetch;
  /** Override the JWKS URI instead of discovering it. */
  readonly jwksUri?: string;
  /** JWKS cache TTL in ms. Default 5 minutes. */
  readonly cacheTtlMs?: number;
  /** Default clock skew (seconds) applied to exp/nbf/iat. Default 0 (strict). */
  readonly clockSkewSeconds?: number;
  /** Minimum gap between unknown-`kid` refetches, in ms. Default 30 seconds. */
  readonly refetchMinIntervalMs?: number;
  /** Clock override (milliseconds) for deterministic tests. */
  readonly now?: () => number;
}

export interface VerifyIdTokenOptions {
  /** Expected audience — the OIDC `client_id`. */
  readonly audience: string | readonly string[];
  /** When provided, the `nonce` claim must match exactly. */
  readonly nonce?: string;
  readonly clockSkewSeconds?: number;
}

export interface VerifyAccessTokenOptions {
  /** Expected audience — the RFC 8707 resource indicator, e.g. `https://zing.quantmail.in`. */
  readonly audience: string | readonly string[];
  /** Scopes that must be present in the token (`scope` string or `scp` array). */
  readonly requiredScopes?: string | readonly string[];
  readonly clockSkewSeconds?: number;
}

export interface JwksVerifier {
  /** Issuer this verifier trusts. */
  readonly issuer: string;
  verifyIdToken(token: string, options: VerifyIdTokenOptions): Promise<QuantIdClaims>;
  verifyAccessToken(token: string, options: VerifyAccessTokenOptions): Promise<QuantIdClaims>;
  /** Drop cached metadata and keys (e.g. after a key-rotation event). */
  clearCache(): void;
}

interface VerifyExpectations {
  readonly kind: 'id_token' | 'access_token';
  readonly audience: string | readonly string[];
  readonly nonce?: string;
  readonly requiredScopes?: string | readonly string[];
  readonly clockSkewSeconds?: number;
}

function decodeJsonObject(segment: string, label: string): Record<string, unknown> {
  let bytes: Uint8Array;
  try {
    bytes = base64UrlToBytes(segment);
  } catch (cause) {
    throw new QuantIdError('malformed_token', `Unable to decode JWS ${label}`, { cause });
  }
  let json: unknown;
  try {
    json = JSON.parse(bytesToUtf8String(bytes)) as unknown;
  } catch (cause) {
    throw new QuantIdError('malformed_token', `JWS ${label} is not valid JSON`, { cause });
  }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    throw new QuantIdError('malformed_token', `JWS ${label} must be a JSON object`);
  }
  return json as Record<string, unknown>;
}

function validateJwks(body: unknown): QuantIdJwk[] {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new QuantIdError('invalid_response', 'JWKS document must be a JSON object');
  }
  const rawKeys = (body as { keys?: unknown }).keys;
  if (!Array.isArray(rawKeys)) {
    throw new QuantIdError('invalid_response', 'JWKS document is missing a "keys" array');
  }
  const result: QuantIdJwk[] = [];
  for (const entry of rawKeys) {
    if (
      entry !== null &&
      typeof entry === 'object' &&
      typeof (entry as Record<string, unknown>)['kty'] === 'string'
    ) {
      result.push(entry as QuantIdJwk);
    }
  }
  return result;
}

function toJsonWebKey(jwk: QuantIdJwk): Record<string, unknown> {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') {
    throw new QuantIdError('unsupported_key', 'JWKS key is not an EC P-256 signing key');
  }
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new QuantIdError('invalid_jwk', 'EC JWK is missing x / y coordinates');
  }
  const key: Record<string, unknown> = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  if (typeof jwk.kid === 'string') key['kid'] = jwk.kid;
  if (typeof jwk.alg === 'string') key['alg'] = jwk.alg;
  if (typeof jwk.use === 'string') key['use'] = jwk.use;
  return key;
}

function toAudienceList(aud: unknown): string[] | undefined {
  if (typeof aud === 'string') return [aud];
  if (Array.isArray(aud) && aud.every((item) => typeof item === 'string')) {
    return aud as string[];
  }
  return undefined;
}

/**
 * Create an ES256 verifier bound to a Quant ID issuer.
 *
 * @throws {QuantIdError} `invalid_parameter` if `issuer` is empty.
 */
export function createJwksVerifier(
  issuer: string,
  options: JwksVerifierOptions = {},
): JwksVerifier {
  const expectedIssuer = normalizeIssuer(issuer);
  const fetchImpl = resolveFetch(options.fetch);
  const nowMs = options.now ?? (() => Date.now());
  const cacheTtlMs = options.cacheTtlMs ?? 300_000;
  const defaultSkew = Math.max(0, Math.trunc(options.clockSkewSeconds ?? 0));
  const refetchMinIntervalMs = Math.max(0, options.refetchMinIntervalMs ?? 30_000);

  let metadataPromise: Promise<QuantIdProviderMetadata> | undefined;
  let keys: QuantIdJwk[] = [];
  let keysExpireAtMs = 0;
  let lastFetchAtMs = -Infinity;
  let inflight: Promise<void> | undefined;

  function getJwksUri(): Promise<string> {
    if (options.jwksUri) return Promise.resolve(options.jwksUri);
    if (!metadataPromise) {
      metadataPromise = discover(expectedIssuer, {
        fetch: fetchImpl,
        cacheTtlMs: 0,
        now: nowMs,
      }).catch((error: unknown) => {
        metadataPromise = undefined;
        throw error;
      });
    }
    return metadataPromise.then((metadata) => metadata.jwks_uri);
  }

  async function loadKeys(force = false): Promise<void> {
    const current = nowMs();
    if (!force && keys.length > 0 && current < keysExpireAtMs) return;
    if (inflight) {
      await inflight;
      return;
    }
    inflight = (async () => {
      const uri = await getJwksUri();
      let response;
      try {
        response = await fetchImpl(uri, {
          method: 'GET',
          headers: { accept: 'application/json' },
        });
      } catch (cause) {
        throw new QuantIdError('network_error', 'Failed to fetch JWKS', { cause });
      }
      const text = await response.text();
      const body = parseJsonSafe(text);
      if (!response.ok) throw parseOAuthError(response.status, body);
      keys = validateJwks(body);
      keysExpireAtMs = nowMs() + cacheTtlMs;
      lastFetchAtMs = nowMs();
    })().finally(() => {
      inflight = undefined;
    });
    await inflight;
  }

  function selectKey(kid: string): QuantIdJwk | undefined {
    return keys.find(
      (key) => key.kid === kid && key.kty === 'EC' && (key.use === undefined || key.use === 'sig'),
    );
  }

  function validateClaims(
    payload: Record<string, unknown>,
    expectations: VerifyExpectations,
  ): void {
    const skew = Math.max(0, Math.trunc(expectations.clockSkewSeconds ?? defaultSkew));
    const nowSeconds = Math.floor(nowMs() / 1000);

    const iss = payload['iss'];
    if (typeof iss !== 'string' || iss.length === 0 || normalizeIssuer(iss) !== expectedIssuer) {
      throw new QuantIdError('invalid_issuer', 'Token issuer does not match the expected issuer');
    }

    const audList = toAudienceList(payload['aud']);
    if (!audList || audList.length === 0) {
      throw new QuantIdError('invalid_audience', 'Token is missing a valid aud claim');
    }
    const expectedAudiences =
      typeof expectations.audience === 'string' ? [expectations.audience] : [...expectations.audience];
    if (expectedAudiences.length === 0 || !expectedAudiences.every((a) => audList.includes(a))) {
      throw new QuantIdError('invalid_audience', 'Token audience does not match the expected audience');
    }

    const exp = payload['exp'];
    if (typeof exp !== 'number' || !Number.isFinite(exp)) {
      throw new QuantIdError('invalid_token', 'Token is missing a numeric exp claim');
    }
    if (nowSeconds >= exp + skew) {
      throw new QuantIdError('token_expired', 'Token has expired');
    }

    const nbf = payload['nbf'];
    if (nbf !== undefined) {
      if (typeof nbf !== 'number' || !Number.isFinite(nbf)) {
        throw new QuantIdError('invalid_token', 'Token nbf claim must be a number');
      }
      if (nowSeconds + skew < nbf) {
        throw new QuantIdError('token_not_yet_valid', 'Token is not yet valid (nbf in the future)');
      }
    }

    const iat = payload['iat'];
    if (typeof iat !== 'number' || !Number.isFinite(iat)) {
      throw new QuantIdError('invalid_token', 'Token is missing a numeric iat claim');
    }
    if (iat > nowSeconds + skew) {
      throw new QuantIdError('invalid_token', 'Token iat is in the future');
    }

    if (expectations.nonce !== undefined && payload['nonce'] !== expectations.nonce) {
      throw new QuantIdError('invalid_nonce', 'id_token nonce does not match the request nonce');
    }

    if (expectations.requiredScopes !== undefined) {
      const required =
        typeof expectations.requiredScopes === 'string'
          ? [expectations.requiredScopes]
          : [...expectations.requiredScopes];
      if (required.length > 0) {
        const granted = new Set<string>();
        const scope = payload['scope'];
        if (typeof scope === 'string') {
          for (const item of scope.split(/\s+/)) if (item.length > 0) granted.add(item);
        }
        const scp = payload['scp'];
        if (Array.isArray(scp)) {
          for (const item of scp) if (typeof item === 'string') granted.add(item);
        }
        const missing = required.filter((scopeName) => !granted.has(scopeName));
        if (missing.length > 0) {
          throw new QuantIdError(
            'insufficient_scope',
            `Access token is missing required scope(s): ${missing.join(', ')}`,
            { body: { missing } },
          );
        }
      }
    }
  }

  async function verifyToken(token: string, expectations: VerifyExpectations): Promise<QuantIdClaims> {
    if (typeof token !== 'string' || token.length === 0) {
      throw new QuantIdError('malformed_token', 'Token must be a non-empty compact JWS');
    }
    const segments = token.split('.');
    if (segments.length !== 3) {
      throw new QuantIdError('malformed_token', 'Compact JWS must have exactly 3 segments');
    }
    const headerSegment = segments[0]!;
    const payloadSegment = segments[1]!;
    const signatureSegment = segments[2]!;
    if (!headerSegment || !payloadSegment || !signatureSegment) {
      throw new QuantIdError('malformed_token', 'Compact JWS contains an empty segment');
    }

    const header = decodeJsonObject(headerSegment, 'header');
    const alg = header['alg'];
    if (alg !== 'ES256') {
      throw new QuantIdError(
        'invalid_alg',
        `Unsupported JWS alg "${String(alg)}"; only ES256 is accepted`,
      );
    }

    const typ = header['typ'];
    if (expectations.kind === 'id_token') {
      if (typ !== undefined && typ !== 'JWT') {
        throw new QuantIdError('invalid_typ', 'id_token has an unexpected typ header');
      }
    } else if (typ !== undefined && typ !== 'JWT' && typ !== 'at+jwt') {
      throw new QuantIdError('invalid_typ', 'Access token has an unexpected typ header');
    }

    const kid = header['kid'];
    if (typeof kid !== 'string' || kid.length === 0) {
      throw new QuantIdError('missing_kid', 'JWS header is missing a kid');
    }

    await loadKeys(false);
    let jwk = selectKey(kid);
    if (!jwk) {
      if (nowMs() - lastFetchAtMs >= refetchMinIntervalMs) {
        await loadKeys(true);
        jwk = selectKey(kid);
      }
    }
    if (!jwk) {
      throw new QuantIdError('unknown_kid', `No JWKS key matches kid "${kid}"`);
    }

    const cryptoImpl = getQuantIdCrypto();
    const cryptoKey = await cryptoImpl.subtle.importKey(
      'jwk',
      toJsonWebKey(jwk),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const signingInput = utf8ToBytes(`${headerSegment}.${payloadSegment}`);
    const signature = base64UrlToBytes(signatureSegment);

    let valid = false;
    try {
      valid = await cryptoImpl.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        cryptoKey,
        signature,
        signingInput,
      );
    } catch (cause) {
      throw new QuantIdError('invalid_signature', 'Signature verification failed', { cause });
    }
    if (!valid) {
      throw new QuantIdError('invalid_signature', 'Signature verification failed');
    }

    const payload = decodeJsonObject(payloadSegment, 'payload');
    validateClaims(payload, expectations);
    return Object.freeze(payload) as QuantIdClaims;
  }

  return Object.freeze({
    issuer: expectedIssuer,
    verifyIdToken(token: string, verifyOptions: VerifyIdTokenOptions): Promise<QuantIdClaims> {
      return verifyToken(token, {
        kind: 'id_token',
        audience: verifyOptions.audience,
        nonce: verifyOptions.nonce,
        clockSkewSeconds: verifyOptions.clockSkewSeconds,
      });
    },
    verifyAccessToken(
      token: string,
      verifyOptions: VerifyAccessTokenOptions,
    ): Promise<QuantIdClaims> {
      return verifyToken(token, {
        kind: 'access_token',
        audience: verifyOptions.audience,
        requiredScopes: verifyOptions.requiredScopes,
        clockSkewSeconds: verifyOptions.clockSkewSeconds,
      });
    },
    clearCache(): void {
      metadataPromise = undefined;
      keys = [];
      keysExpireAtMs = 0;
      lastFetchAtMs = -Infinity;
    },
  });
}
