/**
 * Quant ID — token endpoint operations (RFC 6749 §4.1.3 / §6, RFC 7009).
 *
 * Supports public clients (`none`, PKCE-only) and confidential clients using either
 * `client_secret_basic` or `client_secret_post`. Every failure is normalised to a
 * {@link QuantIdError}; OAuth wire errors keep their code.
 */

import { QuantIdError, parseJsonSafe, parseOAuthError } from './errors.js';
import { bytesToBase64, utf8ToBytes } from './encoding.js';
import { encodeFormBody, resolveFetch } from './http.js';
import type { QuantIdFetch, QuantIdFetchResponse, QuantIdTokenResponse } from './types.js';

export type ClientAuth =
  | { readonly type: 'none'; readonly clientId: string }
  | {
      readonly type: 'client_secret_basic';
      readonly clientId: string;
      readonly clientSecret: string;
    }
  | {
      readonly type: 'client_secret_post';
      readonly clientId: string;
      readonly clientSecret: string;
    };

export interface TokenRequestOptions {
  /** Injectable fetch (defaults to the platform global). */
  readonly fetch?: QuantIdFetch;
  /** How the client authenticates at the token / revocation endpoint. */
  readonly clientAuth: ClientAuth;
}

export interface ExchangeCodeInput {
  readonly tokenEndpoint: string;
  readonly code: string;
  readonly redirectUri: string;
  /** The PKCE verifier whose S256 challenge was sent on the authorization request. */
  readonly codeVerifier: string;
  /** Optional RFC 8707 resource indicator(s) repeated on the token request. */
  readonly resource?: string | readonly string[];
}

export interface RefreshInput {
  readonly tokenEndpoint: string;
  readonly refreshToken: string;
  readonly scope?: string | readonly string[];
  readonly resource?: string | readonly string[];
}

export interface RevokeInput {
  readonly revocationEndpoint: string;
  readonly token: string;
  readonly tokenTypeHint?: 'access_token' | 'refresh_token';
}

function appendResources(
  params: Array<[string, string]>,
  resource: string | readonly string[] | undefined,
): void {
  const list = resource === undefined ? [] : typeof resource === 'string' ? [resource] : resource;
  for (const value of list) {
    if (value.length > 0) params.push(['resource', value]);
  }
}

function applyClientAuth(
  headers: Record<string, string>,
  params: Array<[string, string]>,
  auth: ClientAuth,
): void {
  switch (auth.type) {
    case 'none':
      params.push(['client_id', auth.clientId]);
      break;
    case 'client_secret_post':
      params.push(['client_id', auth.clientId], ['client_secret', auth.clientSecret]);
      break;
    case 'client_secret_basic': {
      // RFC 6749 §2.3.1: form-encode id and secret before base64(standard) encoding.
      const credential = `${encodeURIComponent(auth.clientId)}:${encodeURIComponent(
        auth.clientSecret,
      )}`;
      headers['authorization'] = `Basic ${bytesToBase64(utf8ToBytes(credential))}`;
      break;
    }
  }
}

interface FormPostResult {
  readonly response: QuantIdFetchResponse;
  readonly body: unknown;
}

async function postForm(
  endpoint: string,
  params: Array<[string, string]>,
  options: TokenRequestOptions,
): Promise<FormPostResult> {
  const fetchImpl = resolveFetch(options.fetch);
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  applyClientAuth(headers, params, options.clientAuth);

  let response: QuantIdFetchResponse;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: encodeFormBody(params),
    });
  } catch (cause) {
    throw new QuantIdError('network_error', `Request to ${endpoint} failed: ${String(cause)}`, {
      cause,
    });
  }
  const text = await response.text();
  return { response, body: parseJsonSafe(text) };
}

async function requestToken(
  endpoint: string,
  params: Array<[string, string]>,
  options: TokenRequestOptions,
): Promise<QuantIdTokenResponse> {
  const { response, body } = await postForm(endpoint, params, options);
  if (!response.ok) throw parseOAuthError(response.status, body);
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new QuantIdError('invalid_response', 'Token endpoint returned a non-JSON object', {
      status: response.status,
    });
  }
  const token = body as Record<string, unknown>;
  if (typeof token['access_token'] !== 'string' || typeof token['token_type'] !== 'string') {
    throw new QuantIdError(
      'invalid_response',
      'Token response is missing required access_token / token_type',
      { status: response.status, body },
    );
  }
  return token as unknown as QuantIdTokenResponse;
}

/** Exchange an authorization code (with its PKCE verifier) for tokens. */
export async function exchangeCode(
  input: ExchangeCodeInput,
  options: TokenRequestOptions,
): Promise<QuantIdTokenResponse> {
  const params: Array<[string, string]> = [
    ['grant_type', 'authorization_code'],
    ['code', input.code],
    ['redirect_uri', input.redirectUri],
    ['code_verifier', input.codeVerifier],
  ];
  appendResources(params, input.resource);
  return requestToken(input.tokenEndpoint, params, options);
}

/** Exchange a refresh token for a new access token (and possibly a rotated refresh token). */
export async function refresh(
  input: RefreshInput,
  options: TokenRequestOptions,
): Promise<QuantIdTokenResponse> {
  const params: Array<[string, string]> = [
    ['grant_type', 'refresh_token'],
    ['refresh_token', input.refreshToken],
  ];
  const scopeValue = input.scope;
  if (scopeValue !== undefined) {
    const scope = typeof scopeValue === 'string' ? scopeValue : scopeValue.join(' ');
    params.push(['scope', scope]);
  }
  appendResources(params, input.resource);
  return requestToken(input.tokenEndpoint, params, options);
}

/** Revoke an access or refresh token (RFC 7009). Resolves on a 2xx response. */
export async function revoke(input: RevokeInput, options: TokenRequestOptions): Promise<void> {
  const params: Array<[string, string]> = [['token', input.token]];
  if (input.tokenTypeHint !== undefined) {
    params.push(['token_type_hint', input.tokenTypeHint]);
  }
  const { response, body } = await postForm(input.revocationEndpoint, params, options);
  if (!response.ok) throw parseOAuthError(response.status, body);
}
