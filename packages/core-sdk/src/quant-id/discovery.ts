/**
 * Quant ID — OpenID Provider discovery.
 *
 * Fetches `<issuer>/.well-known/openid-configuration`, validates the required
 * endpoints, and enforces the OIDC issuer-match rule: the `issuer` advertised in the
 * document must equal the issuer that was requested (after trailing-slash
 * normalisation). Results are cached in-memory with a configurable TTL.
 */

import { QuantIdError, parseJsonSafe, parseOAuthError } from './errors.js';
import { resolveFetch } from './http.js';
import type { QuantIdFetch, QuantIdProviderMetadata } from './types.js';

/** Default issuer for Quant ID unless the deployment overrides it. */
export const DEFAULT_QUANT_ID_ISSUER = 'https://id.quantmail.in/oidc';

const DEFAULT_CACHE_TTL_MS = 300_000;

interface CacheEntry {
  readonly metadata: QuantIdProviderMetadata;
  readonly expiresAt: number;
}

const discoveryCache = new Map<string, CacheEntry>();

export interface DiscoverOptions {
  /** Injectable fetch (defaults to the platform global). */
  readonly fetch?: QuantIdFetch;
  /** Discovery cache TTL in ms; `0` (or negative) disables caching. Default 5 minutes. */
  readonly cacheTtlMs?: number;
  /** Clock override for deterministic caching tests. */
  readonly now?: () => number;
}

/** Strip trailing slashes so `https://a/` and `https://a` are the same issuer. */
export function normalizeIssuer(issuer: string): string {
  if (typeof issuer !== 'string' || issuer.trim().length === 0) {
    throw new QuantIdError('invalid_parameter', 'issuer must be a non-empty string');
  }
  return issuer.trim().replace(/\/+$/, '');
}

/** The discovery document URL for an issuer. */
export function discoverUrl(issuer: string): string {
  return `${normalizeIssuer(issuer)}/.well-known/openid-configuration`;
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new QuantIdError('invalid_response', `Discovery document is missing string "${key}"`);
  }
  return value;
}

function asStringArray(value: unknown): readonly string[] | undefined {
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value as string[];
  }
  return undefined;
}

function validateMetadata(body: unknown): QuantIdProviderMetadata {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new QuantIdError('invalid_response', 'Discovery document must be a JSON object');
  }
  const record = body as Record<string, unknown>;
  const metadata: Record<string, unknown> = {
    issuer: requireString(record, 'issuer'),
    authorization_endpoint: requireString(record, 'authorization_endpoint'),
    token_endpoint: requireString(record, 'token_endpoint'),
    jwks_uri: requireString(record, 'jwks_uri'),
  };
  for (const key of [
    'userinfo_endpoint',
    'introspection_endpoint',
    'revocation_endpoint',
    'end_session_endpoint',
  ]) {
    if (typeof record[key] === 'string') metadata[key] = record[key];
  }
  for (const key of [
    'response_types_supported',
    'grant_types_supported',
    'code_challenge_methods_supported',
    'scopes_supported',
    'token_endpoint_auth_methods_supported',
    'id_token_signing_alg_values_supported',
  ]) {
    const parsed = asStringArray(record[key]);
    if (parsed) metadata[key] = parsed;
  }
  if (typeof record['resource_indicators_supported'] === 'boolean') {
    metadata['resource_indicators_supported'] = record['resource_indicators_supported'];
  }
  return metadata as unknown as QuantIdProviderMetadata;
}

/**
 * Discover and validate provider metadata for `issuer`.
 *
 * @throws {QuantIdError} `issuer_mismatch` if the document's issuer differs from the
 * requested one, or `http_error` / a wire OAuth code on a non-2xx response.
 */
export async function discover(
  issuer: string,
  options: DiscoverOptions = {},
): Promise<QuantIdProviderMetadata> {
  const normalized = normalizeIssuer(issuer);
  const now = options.now ?? (() => Date.now());
  const ttl = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;

  if (ttl > 0) {
    const cached = discoveryCache.get(normalized);
    if (cached && cached.expiresAt > now()) return cached.metadata;
  }

  const fetchImpl = resolveFetch(options.fetch);
  const url = discoverUrl(normalized);

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
  } catch (cause) {
    throw new QuantIdError('network_error', `Failed to fetch discovery document: ${String(cause)}`, {
      cause,
    });
  }

  const text = await response.text();
  const body = parseJsonSafe(text);
  if (!response.ok) throw parseOAuthError(response.status, body);

  const metadata = validateMetadata(body);
  if (normalizeIssuer(metadata.issuer) !== normalized) {
    throw new QuantIdError(
      'issuer_mismatch',
      `Discovery issuer "${metadata.issuer}" does not match requested "${normalized}"`,
      { body },
    );
  }

  const frozen = Object.freeze(metadata);
  if (ttl > 0) {
    discoveryCache.set(normalized, { metadata: frozen, expiresAt: now() + ttl });
  }
  return frozen;
}

/** Clear the in-process discovery cache (useful in tests and long-lived workers). */
export function clearDiscoveryCache(): void {
  discoveryCache.clear();
}
