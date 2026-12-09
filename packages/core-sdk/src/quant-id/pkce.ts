/**
 * Quant ID — PKCE (RFC 7636, S256) and CSPRNG helpers.
 *
 * All randomness comes from `globalThis.crypto.getRandomValues` and the challenge is
 * computed with `globalThis.crypto.subtle`, so this file is byte-for-byte portable
 * across Node 22, Cloudflare Workers, browsers and React Native (with a WebCrypto
 * polyfill).
 */

import { QuantIdError } from './errors.js';
import { bytesToBase64Url, utf8ToBytes } from './encoding.js';
import { getQuantIdCrypto } from './webcrypto.js';

/** RFC 7636 §4.1 verifier charset. */
const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;

export interface PkcePair {
  /** 43–128 character high-entropy verifier, kept secret by the client. */
  readonly verifier: string;
  /** `BASE64URL(SHA256(ASCII(verifier)))` — the S256 challenge. */
  readonly challenge: string;
  /** Always `S256`; Quant ID rejects `plain`. */
  readonly method: 'S256';
}

function getRandomValues(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  getQuantIdCrypto().getRandomValues(bytes);
  return bytes;
}

/** Cryptographically random, unpadded base64url string of `byteLength` random bytes. */
export function randomBase64Url(byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 16 || byteLength > 96) {
    throw new QuantIdError('invalid_parameter', 'random byte length must be 16..96');
  }
  return bytesToBase64Url(getRandomValues(byteLength));
}

/** Generate a 256-bit OAuth `state` value (base64url, 43 chars). */
export function generateState(): string {
  return bytesToBase64Url(getRandomValues(32));
}

/** Generate a 256-bit OIDC `nonce` value (base64url, 43 chars). */
export function generateNonce(): string {
  return bytesToBase64Url(getRandomValues(32));
}

/**
 * Compute the S256 PKCE challenge for a given verifier.
 * Exposed so callers can reproduce the RFC 7636 Appendix B test vector.
 */
export async function codeChallengeS256(verifier: string): Promise<string> {
  if (!PKCE_VERIFIER_PATTERN.test(verifier)) {
    throw new QuantIdError(
      'invalid_parameter',
      'PKCE verifier must be 43–128 characters from [A-Za-z0-9-._~]',
    );
  }
  const digest = await getQuantIdCrypto().subtle.digest('SHA-256', utf8ToBytes(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

/**
 * Create a fresh PKCE verifier/challenge pair. The verifier is a 43-character
 * base64url string (32 random bytes), which satisfies RFC 7636's 43–128 bound.
 */
export async function createPkcePair(byteLength = 32): Promise<PkcePair> {
  const verifier = randomBase64Url(byteLength);
  if (!PKCE_VERIFIER_PATTERN.test(verifier)) {
    throw new QuantIdError('invalid_parameter', 'Generated PKCE verifier failed RFC 7636 checks');
  }
  const challenge = await codeChallengeS256(verifier);
  return Object.freeze({ verifier, challenge, method: 'S256' as const });
}
