/**
 * Quant ID — minimal structural WebCrypto surface.
 *
 * `lib: ["ES2022"]` + `@types/node` expose `crypto` as a value but not the DOM type
 * names (`Crypto`, `JsonWebKey`, `CryptoKey`) as globals. Declaring the small slice we
 * use keeps this module portable (Node 22, Workers, browsers, React Native polyfill)
 * without pulling in `lib.dom` or `node:crypto` types.
 */

import { QuantIdError } from './errors.js';

export interface QuantIdSubtle {
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
  generateKey(
    algorithm: { readonly name: string; readonly namedCurve?: string },
    extractable: boolean,
    keyUsages: readonly string[],
  ): Promise<unknown>;
  exportKey(format: 'jwk', key: unknown): Promise<unknown>;
  importKey(
    format: 'jwk',
    keyData: Record<string, unknown>,
    algorithm: { readonly name: string; readonly namedCurve?: string },
    extractable: boolean,
    keyUsages: readonly string[],
  ): Promise<unknown>;
  sign(
    algorithm: { readonly name: string; readonly hash?: string },
    key: unknown,
    data: Uint8Array,
  ): Promise<ArrayBuffer>;
  verify(
    algorithm: { readonly name: string; readonly hash?: string },
    key: unknown,
    signature: Uint8Array,
    data: Uint8Array,
  ): Promise<boolean>;
}

export interface QuantIdCrypto {
  readonly subtle: QuantIdSubtle;
  getRandomValues<T extends ArrayBufferView>(array: T): T;
}

/** Return the platform WebCrypto implementation or throw a typed error. */
export function getQuantIdCrypto(): QuantIdCrypto {
  const cryptoImpl = (globalThis as unknown as { crypto?: QuantIdCrypto }).crypto;
  if (!cryptoImpl || !cryptoImpl.subtle) {
    throw new QuantIdError('crypto_unavailable', 'WebCrypto subtle API is not available');
  }
  return cryptoImpl;
}
