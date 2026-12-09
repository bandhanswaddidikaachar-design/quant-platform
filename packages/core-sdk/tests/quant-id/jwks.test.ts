import { describe, expect, it } from 'vitest';
import { createJwksVerifier, type JwksVerifierOptions } from '../../src/quant-id/jwks.js';
import type { QuantIdFetch, QuantIdJwk } from '../../src/quant-id/types.js';
import {
  discoveryDoc,
  expectError,
  generateEs256Key,
  makeFakeFetch,
  signJwt,
} from './helpers.js';

const ISSUER = 'https://mail.quantmail.in/oidc';
const JWKS_URI = `${ISSUER}/jwks`;
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;
const CLIENT_ID = 'quant-web';
const ZING_RESOURCE = 'https://zing.quantmail.in';

const NOW_MS = 1_760_000_000_000;
const NOW_SECONDS = Math.floor(NOW_MS / 1000);

const key = await generateEs256Key('kid-2026');

function idClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: ISSUER,
    sub: 'user-1',
    aud: CLIENT_ID,
    exp: NOW_SECONDS + 300,
    iat: NOW_SECONDS - 10,
    nonce: 'nonce-1',
    email: 'founder@quantmail.in',
    email_verified: true,
    name: 'Founder',
    preferred_username: 'founder',
    ...overrides,
  };
}

function accessClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: ISSUER,
    sub: 'user-1',
    aud: ZING_RESOURCE,
    exp: NOW_SECONDS + 300,
    iat: NOW_SECONDS - 10,
    scope: 'zing.post zing.read',
    ...overrides,
  };
}

function staticJwks(keys: QuantIdJwk[]): QuantIdFetch {
  return makeFakeFetch({
    [DISCOVERY_URL]: () => ({ body: discoveryDoc(ISSUER, JWKS_URI) }),
    [JWKS_URI]: () => ({ body: { keys } }),
  });
}

function makeVerifier(
  fetchImpl: QuantIdFetch,
  overrides: Partial<JwksVerifierOptions> = {},
) {
  return createJwksVerifier(ISSUER, {
    fetch: fetchImpl,
    now: () => NOW_MS,
    cacheTtlMs: 60_000,
    refetchMinIntervalMs: 0,
    ...overrides,
  });
}

describe('Quant ID JWKS verifier (ES256)', () => {
  it('verifies a good id_token and returns claims', async () => {
    const verifier = makeVerifier(staticJwks([key.publicJwk]));
    const token = await signJwt(
      { alg: 'ES256', typ: 'JWT', kid: key.kid },
      idClaims(),
      key.privateKey,
    );
    const claims = await verifier.verifyIdToken(token, {
      audience: CLIENT_ID,
      nonce: 'nonce-1',
    });
    expect(claims.sub).toBe('user-1');
    expect(claims.email).toBe('founder@quantmail.in');
    expect(claims.email_verified).toBe(true);
    expect(claims.preferred_username).toBe('founder');
  });

  it('rejects a token with the wrong issuer', async () => {
    const verifier = makeVerifier(staticJwks([key.publicJwk]));
    const token = await signJwt(
      { alg: 'ES256', typ: 'JWT', kid: key.kid },
      idClaims({ iss: 'https://evil.example/oidc' }),
      key.privateKey,
    );
    const error = await expectError(verifier.verifyIdToken(token, { audience: CLIENT_ID }));
    expect(error.code).toBe('invalid_issuer');
  });

  it('rejects a token with the wrong audience', async () => {
    const verifier = makeVerifier(staticJwks([key.publicJwk]));
    const token = await signJwt(
      { alg: 'ES256', typ: 'JWT', kid: key.kid },
      idClaims({ aud: 'another-client' }),
      key.privateKey,
    );
    const error = await expectError(verifier.verifyIdToken(token, { audience: CLIENT_ID }));
    expect(error.code).toBe('invalid_audience');
  });

  it('rejects an expired token', async () => {
    const verifier = makeVerifier(staticJwks([key.publicJwk]));
    const token = await signJwt(
      { alg: 'ES256', typ: 'JWT', kid: key.kid },
      idClaims({ exp: NOW_SECONDS - 10 }),
      key.privateKey,
    );
    const error = await expectError(verifier.verifyIdToken(token, { audience: CLIENT_ID }));
    expect(error.code).toBe('token_expired');
  });

  it('rejects any alg other than ES256 (including none / HS256) before key lookup', async () => {
    const verifier = makeVerifier(staticJwks([key.publicJwk]));
    const hsToken = await signJwt({ alg: 'HS256', typ: 'JWT', kid: key.kid }, idClaims(), key.privateKey);
    const noneToken = await signJwt({ alg: 'none', typ: 'JWT' }, idClaims(), key.privateKey);

    expect((await expectError(verifier.verifyIdToken(hsToken, { audience: CLIENT_ID }))).code).toBe(
      'invalid_alg',
    );
    expect(
      (await expectError(verifier.verifyIdToken(noneToken, { audience: CLIENT_ID }))).code,
    ).toBe('invalid_alg');
  });

  it('rejects a mismatched nonce', async () => {
    const verifier = makeVerifier(staticJwks([key.publicJwk]));
    const token = await signJwt(
      { alg: 'ES256', typ: 'JWT', kid: key.kid },
      idClaims({ nonce: 'nonce-1' }),
      key.privateKey,
    );
    const error = await expectError(
      verifier.verifyIdToken(token, { audience: CLIENT_ID, nonce: 'other-nonce' }),
    );
    expect(error.code).toBe('invalid_nonce');
  });

  it('rejects an id_token with an unexpected typ header', async () => {
    const verifier = makeVerifier(staticJwks([key.publicJwk]));
    const token = await signJwt(
      { alg: 'ES256', typ: 'at+jwt', kid: key.kid },
      idClaims(),
      key.privateKey,
    );
    const error = await expectError(verifier.verifyIdToken(token, { audience: CLIENT_ID }));
    expect(error.code).toBe('invalid_typ');
  });

  it('refetches once on an unknown kid and then verifies', async () => {
    let jwksCalls = 0;
    const fetchImpl = makeFakeFetch({
      [DISCOVERY_URL]: () => ({ body: discoveryDoc(ISSUER, JWKS_URI) }),
      [JWKS_URI]: () => {
        jwksCalls += 1;
        return { body: { keys: jwksCalls === 1 ? [] : [key.publicJwk] } };
      },
    });
    const verifier = makeVerifier(fetchImpl);
    const token = await signJwt(
      { alg: 'ES256', typ: 'JWT', kid: key.kid },
      idClaims(),
      key.privateKey,
    );

    const claims = await verifier.verifyIdToken(token, {
      audience: CLIENT_ID,
      nonce: 'nonce-1',
    });
    expect(claims.sub).toBe('user-1');
    expect(jwksCalls).toBe(2);
  });

  it('rejects a tampered signature', async () => {
    const verifier = makeVerifier(staticJwks([key.publicJwk]));
    const token = await signJwt(
      { alg: 'ES256', typ: 'JWT', kid: key.kid },
      idClaims(),
      key.privateKey,
    );
    const [encodedHeader, encodedPayload, encodedSignature] = token.split('.') as [
      string,
      string,
      string,
    ];
    const flipped = encodedSignature.charAt(0) === 'A' ? 'B' : 'A';
    const tampered = `${encodedHeader}.${encodedPayload}.${flipped}${encodedSignature.slice(1)}`;

    const error = await expectError(
      verifier.verifyIdToken(tampered, { audience: CLIENT_ID, nonce: 'nonce-1' }),
    );
    expect(error.code).toBe('invalid_signature');
  });

  it('verifies access tokens by resource audience and required scopes', async () => {
    const verifier = makeVerifier(staticJwks([key.publicJwk]));
    const token = await signJwt(
      { alg: 'ES256', typ: 'at+jwt', kid: key.kid },
      accessClaims(),
      key.privateKey,
    );

    const claims = await verifier.verifyAccessToken(token, {
      audience: ZING_RESOURCE,
      requiredScopes: ['zing.post'],
    });
    expect(claims.scope).toBe('zing.post zing.read');

    const error = await expectError(
      verifier.verifyAccessToken(token, {
        audience: ZING_RESOURCE,
        requiredScopes: ['git.repo'],
      }),
    );
    expect(error.code).toBe('insufficient_scope');
  });

  it('rejects an access token minted for a different resource', async () => {
    const verifier = makeVerifier(staticJwks([key.publicJwk]));
    const token = await signJwt(
      { alg: 'ES256', typ: 'at+jwt', kid: key.kid },
      accessClaims({ aud: 'https://git.quantrinity.in' }),
      key.privateKey,
    );
    const error = await expectError(
      verifier.verifyAccessToken(token, { audience: ZING_RESOURCE }),
    );
    expect(error.code).toBe('invalid_audience');
  });
});
