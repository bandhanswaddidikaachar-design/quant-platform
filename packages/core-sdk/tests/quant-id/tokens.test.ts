import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { QuantIdError } from '../../src/quant-id/errors.js';
import { exchangeCode, refresh, revoke } from '../../src/quant-id/tokens.js';
import { makeFakeFetch } from './helpers.js';

const TOKEN_URL = 'https://mail.quantmail.in/oidc/token';
const REVOKE_URL = 'https://mail.quantmail.in/oidc/token/revocation';

interface Captured {
  auth?: string;
  contentType?: string;
  body?: string;
}

describe('Quant ID token operations', () => {
  it('exchanges an authorization code with PKCE and client_secret_basic', async () => {
    const captured: Captured = {};
    const fetchImpl = makeFakeFetch({
      [TOKEN_URL]: (init) => {
        captured.auth = init?.headers?.['authorization'];
        captured.contentType = init?.headers?.['content-type'];
        captured.body = init?.body;
        return {
          body: {
            access_token: 'access-1',
            token_type: 'Bearer',
            expires_in: 3600,
            refresh_token: 'refresh-1',
            id_token: 'header.payload.signature',
            scope: 'openid email profile',
          },
        };
      },
    });

    const tokens = await exchangeCode(
      {
        tokenEndpoint: TOKEN_URL,
        code: 'code-1',
        redirectUri: 'https://app.example/cb',
        codeVerifier: 'v'.repeat(43),
        resource: 'https://zing.quantmail.in',
      },
      {
        fetch: fetchImpl,
        clientAuth: { type: 'client_secret_basic', clientId: 'web', clientSecret: 's3cret' },
      },
    );

    expect(tokens.access_token).toBe('access-1');
    expect(tokens.refresh_token).toBe('refresh-1');
    expect(captured.contentType).toBe('application/x-www-form-urlencoded');
    expect(captured.body).toContain('grant_type=authorization_code');
    expect(captured.body).toContain('code=code-1');
    expect(captured.body).toContain('redirect_uri=https%3A%2F%2Fapp.example%2Fcb');
    expect(captured.body).toContain(`code_verifier=${'v'.repeat(43)}`);
    expect(captured.body).toContain('resource=https%3A%2F%2Fzing.quantmail.in');
    expect(captured.body).not.toContain('client_secret=');

    expect(captured.auth?.startsWith('Basic ')).toBe(true);
    const decoded = Buffer.from((captured.auth ?? '').slice(6), 'base64').toString('utf8');
    expect(decoded).toBe('web:s3cret');
  });

  it('sends client_secret_post credentials in the form body for a public-style client', async () => {
    let body = '';
    const fetchImpl = makeFakeFetch({
      [TOKEN_URL]: (init) => {
        body = init?.body ?? '';
        return { body: { access_token: 'at', token_type: 'Bearer' } };
      },
    });

    await exchangeCode(
      {
        tokenEndpoint: TOKEN_URL,
        code: 'c',
        redirectUri: 'https://app.example/cb',
        codeVerifier: 'v'.repeat(43),
      },
      { fetch: fetchImpl, clientAuth: { type: 'client_secret_post', clientId: 'svc', clientSecret: 'post-secret' } },
    );

    expect(body).toContain('client_id=svc');
    expect(body).toContain('client_secret=post-secret');
  });

  it('parses OAuth error responses into a typed QuantIdError', async () => {
    const fetchImpl = makeFakeFetch({
      [TOKEN_URL]: () => ({
        status: 400,
        body: { error: 'invalid_grant', error_description: 'authorization code expired' },
      }),
    });

    let caught: unknown;
    try {
      await exchangeCode(
        {
          tokenEndpoint: TOKEN_URL,
          code: 'expired',
          redirectUri: 'https://app.example/cb',
          codeVerifier: 'v'.repeat(43),
        },
        { fetch: fetchImpl, clientAuth: { type: 'none', clientId: 'app' } },
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(QuantIdError);
    const typed = caught as QuantIdError;
    expect(typed.code).toBe('invalid_grant');
    expect(typed.status).toBe(400);
    expect(typed.description).toBe('authorization code expired');
  });

  it('refreshes with scope + resource and revokes a token', async () => {
    let refreshBody = '';
    let revokeBody = '';
    let revokeAuth: string | undefined;
    const fetchImpl = makeFakeFetch({
      [TOKEN_URL]: (init) => {
        refreshBody = init?.body ?? '';
        return { body: { access_token: 'access-2', token_type: 'Bearer', expires_in: 900 } };
      },
      [REVOKE_URL]: (init) => {
        revokeBody = init?.body ?? '';
        revokeAuth = init?.headers?.['authorization'];
        return { status: 200, body: '' };
      },
    });

    const refreshed = await refresh(
      {
        tokenEndpoint: TOKEN_URL,
        refreshToken: 'refresh-1',
        scope: ['openid', 'email'],
        resource: ['https://mail.quantmail.in'],
      },
      { fetch: fetchImpl, clientAuth: { type: 'none', clientId: 'app' } },
    );
    expect(refreshed.access_token).toBe('access-2');
    expect(refreshBody).toContain('grant_type=refresh_token');
    expect(refreshBody).toContain('refresh_token=refresh-1');
    expect(refreshBody).toContain('scope=openid%20email');
    expect(refreshBody).toContain('resource=https%3A%2F%2Fmail.quantmail.in');

    await expect(
      revoke(
        { revocationEndpoint: REVOKE_URL, token: 'access-2', tokenTypeHint: 'access_token' },
        { fetch: fetchImpl, clientAuth: { type: 'none', clientId: 'app' } },
      ),
    ).resolves.toBeUndefined();
    expect(revokeBody).toContain('token=access-2');
    expect(revokeBody).toContain('token_type_hint=access_token');
    expect(revokeAuth).toBeUndefined();
  });
});
