import { describe, expect, it } from 'vitest';
import {
  codeChallengeS256,
  createPkcePair,
  generateNonce,
  generateState,
} from '../../src/quant-id/pkce.js';
import { expectError } from './helpers.js';

describe('Quant ID PKCE (RFC 7636 S256)', () => {
  it('reproduces the RFC 7636 Appendix B test vector', async () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = await codeChallengeS256(verifier);
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('creates a 43–128 char url-safe verifier bound to its S256 challenge', async () => {
    const pair = await createPkcePair();
    expect(pair.method).toBe('S256');
    expect(pair.verifier.length).toBeGreaterThanOrEqual(43);
    expect(pair.verifier.length).toBeLessThanOrEqual(128);
    expect(pair.verifier).toMatch(/^[A-Za-z0-9\-._~]+$/);
    expect(pair.challenge).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await codeChallengeS256(pair.verifier)).toBe(pair.challenge);
  });

  it('produces distinct 256-bit state and nonce values', () => {
    const first = generateState();
    const second = generateState();
    const nonce = generateNonce();
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('rejects verifiers outside the RFC 7636 length/charset bounds', async () => {
    const error = await expectError(codeChallengeS256('too-short'));
    expect(error.code).toBe('invalid_parameter');
  });
});
