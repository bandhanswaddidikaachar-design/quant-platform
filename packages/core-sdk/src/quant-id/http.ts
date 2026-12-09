/**
 * Quant ID — transport helpers shared by discovery and token operations.
 */

import { QuantIdError } from './errors.js';
import type { QuantIdFetch } from './types.js';

/**
 * Return the caller-supplied `fetch`, or resolve the platform global. Throws a
 * typed error when no implementation is available so callers get an actionable
 * message instead of a `TypeError`.
 */
export function resolveFetch(provided?: QuantIdFetch): QuantIdFetch {
  if (provided) return provided;
  const globalFetch = (globalThis as { fetch?: unknown }).fetch;
  if (typeof globalFetch !== 'function') {
    throw new QuantIdError(
      'fetch_unavailable',
      'No fetch implementation available; pass { fetch } explicitly',
    );
  }
  return globalFetch as QuantIdFetch;
}

/** Serialize ordered key/value pairs as `application/x-www-form-urlencoded`. */
export function encodeFormBody(params: ReadonlyArray<readonly [string, string]>): string {
  return params
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
}
