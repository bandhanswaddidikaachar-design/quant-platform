import { expect } from 'vitest';
import { QuantIdError } from '../../src/quant-id/errors.js';
import {
  base64UrlEncodeString,
  bytesToBase64Url,
  utf8ToBytes,
} from '../../src/quant-id/encoding.js';
import { getQuantIdCrypto } from '../../src/quant-id/webcrypto.js';
import type {
  QuantIdFetch,
  QuantIdFetchResponse,
  QuantIdJwk,
  QuantIdRequestInit,
} from '../../src/quant-id/types.js';

export interface TestKeyPair {
  readonly kid: string;
  readonly privateKey: unknown;
  readonly publicJwk: QuantIdJwk;
}

/** Generate a throwaway P-256 signing key using the runtime WebCrypto. */
export async function generateEs256Key(kid = 'kid-1'): Promise<TestKeyPair> {
  const subtle = getQuantIdCrypto().subtle;
  const keyPair = (await subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as { privateKey: unknown; publicKey: unknown };
  const exported = (await subtle.exportKey('jwk', keyPair.publicKey)) as Record<string, unknown>;
  const publicJwk = { ...exported, kid, use: 'sig', alg: 'ES256' } as unknown as QuantIdJwk;
  return { kid, privateKey: keyPair.privateKey, publicJwk };
}

/** Sign a compact JWS with ES256, producing the raw `r || s` JOSE signature. */
export async function signJwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: unknown,
): Promise<string> {
  const encodedHeader = base64UrlEncodeString(JSON.stringify(header));
  const encodedPayload = base64UrlEncodeString(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = await getQuantIdCrypto().subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    utf8ToBytes(signingInput),
  );
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export interface FakeResult {
  readonly status?: number;
  readonly body: unknown;
}

export type FakeRoute = (init?: QuantIdRequestInit) => FakeResult | Promise<FakeResult>;

/** Build a `QuantIdFetch` from exact-URL routes; unexpected URLs fail loudly. */
export function makeFakeFetch(routes: Record<string, FakeRoute>): QuantIdFetch {
  return async (url, init) => {
    const route = routes[url];
    if (!route) throw new Error(`Unexpected fetch to ${url}`);
    const result = await route(init);
    const status = result.status ?? 200;
    const text = typeof result.body === 'string' ? result.body : JSON.stringify(result.body);
    const response: QuantIdFetchResponse = {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
    };
    return response;
  };
}

/** A representative Quant ID discovery document. */
export function discoveryDoc(issuer: string, jwksUri: string): Record<string, unknown> {
  return {
    issuer,
    authorization_endpoint: `${issuer}/auth`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: jwksUri,
    userinfo_endpoint: `${issuer}/me`,
    introspection_endpoint: `${issuer}/token/introspection`,
    revocation_endpoint: `${issuer}/token/revocation`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['openid', 'offline_access', 'email', 'profile'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    id_token_signing_alg_values_supported: ['ES256'],
    resource_indicators_supported: true,
  };
}

/** Await a promise expected to reject and return the `QuantIdError`. */
export async function expectError(promise: Promise<unknown>): Promise<QuantIdError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(QuantIdError);
    return error as QuantIdError;
  }
  throw new Error('Expected operation to reject with QuantIdError');
}
