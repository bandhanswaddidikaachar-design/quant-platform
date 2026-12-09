import { describe, expect, it } from 'vitest';
import { discover, discoverUrl, normalizeIssuer } from '../../src/quant-id/discovery.js';
import { discoveryDoc, expectError, makeFakeFetch } from './helpers.js';

const ISSUER = 'https://mail.quantmail.in/oidc';
const JWKS_URI = 'https://mail.quantmail.in/oidc/jwks';
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;

describe('Quant ID discovery', () => {
  it('fetches and normalises provider metadata', async () => {
    const fetchImpl = makeFakeFetch({
      [DISCOVERY_URL]: () => ({ body: discoveryDoc(ISSUER, JWKS_URI) }),
    });

    const metadata = await discover(ISSUER, { fetch: fetchImpl, cacheTtlMs: 0 });
    expect(metadata.issuer).toBe(ISSUER);
    expect(metadata.token_endpoint).toBe(`${ISSUER}/token`);
    expect(metadata.jwks_uri).toBe(JWKS_URI);
    expect(metadata.code_challenge_methods_supported).toEqual(['S256']);
    expect(metadata.id_token_signing_alg_values_supported).toEqual(['ES256']);
  });

  it('rejects a discovery document whose issuer does not match the request', async () => {
    const fetchImpl = makeFakeFetch({
      [DISCOVERY_URL]: () => ({
        body: discoveryDoc('https://attacker.example/oidc', 'https://attacker.example/jwks'),
      }),
    });

    const error = await expectError(discover(ISSUER, { fetch: fetchImpl, cacheTtlMs: 0 }));
    expect(error.code).toBe('issuer_mismatch');
  });

  it('normalises trailing slashes and builds the discovery URL', () => {
    expect(normalizeIssuer('https://mail.quantmail.in/oidc/')).toBe(ISSUER);
    expect(discoverUrl('https://mail.quantmail.in/oidc/')).toBe(DISCOVERY_URL);
  });
});
