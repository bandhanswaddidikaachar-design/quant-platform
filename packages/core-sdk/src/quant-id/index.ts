/**
 * Quant ID (QuantMail OIDC) — zero-dependency client subpath (`@quant/core-sdk/quant-id`).
 *
 * WebCrypto + fetch only, so this entry runs on Node 22, Cloudflare Workers, browsers
 * and React Native (with a WebCrypto polyfill). The Node-only loopback helper lives in
 * `@quant/core-sdk/quant-id/loopback` and is intentionally NOT re-exported here so this
 * module stays free of `node:*` imports.
 */

export * from './errors.js';
export type * from './types.js';
export {
  DEFAULT_QUANT_ID_ISSUER,
  clearDiscoveryCache,
  discover,
  discoverUrl,
  normalizeIssuer,
} from './discovery.js';
export type { DiscoverOptions } from './discovery.js';
export * from './pkce.js';
export * from './authorize.js';
export * from './tokens.js';
export * from './jwks.js';
