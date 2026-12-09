import { describe, expect, it } from 'vitest';
import { buildAuthorizeUrl } from '../../src/quant-id/authorize.js';

describe('Quant ID authorize URL', () => {
  it('encodes PKCE, scope, state, nonce, prompt and repeated resource indicators', () => {
    const url = buildAuthorizeUrl({
      authorizationEndpoint: 'https://mail.quantmail.in/oidc/auth',
      clientId: 'quant-cli',
      redirectUri: 'http://127.0.0.1:53682/callback',
      scope: 'openid offline_access email profile',
      resource: ['https://zing.quantmail.in', 'https://mail.quantmail.in'],
      state: 'state-abc',
      nonce: 'nonce-xyz',
      codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      prompt: 'consent',
    });

    expect(url.startsWith('https://mail.quantmail.in/oidc/auth?')).toBe(true);
    expect(url).toContain('response_type=code');
    expect(url).toContain('client_id=quant-cli');
    expect(url).toContain('redirect_uri=http%3A%2F%2F127.0.0.1%3A53682%2Fcallback');
    expect(url).toContain('scope=openid%20offline_access%20email%20profile');
    expect(url).toContain('state=state-abc');
    expect(url).toContain('nonce=nonce-xyz');
    expect(url).toContain('code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(url).toContain('code_challenge_method=S256');
    expect(url).toContain('prompt=consent');
    expect(url).toContain('resource=https%3A%2F%2Fzing.quantmail.in');
    expect(url).toContain('resource=https%3A%2F%2Fmail.quantmail.in');
  });

  it('derives <issuer>/auth and joins array scopes with spaces', () => {
    const url = buildAuthorizeUrl({
      issuer: 'https://mail.quantmail.in/oidc/',
      clientId: 'web',
      redirectUri: 'https://app.example/cb',
      scope: ['openid', 'email', 'profile'],
      state: 's',
      codeChallenge: 'c',
    });
    expect(url.startsWith('https://mail.quantmail.in/oidc/auth?')).toBe(true);
    expect(url).toContain('scope=openid%20email%20profile');
  });

  it('throws missing_parameter when neither endpoint nor issuer is supplied', () => {
    expect(() =>
      buildAuthorizeUrl({
        clientId: 'web',
        redirectUri: 'https://app.example/cb',
        scope: 'openid',
        state: 's',
        codeChallenge: 'c',
      }),
    ).toThrow(/authorizationEndpoint or issuer/);
  });
});
