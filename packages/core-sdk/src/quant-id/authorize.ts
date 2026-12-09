/**
 * Quant ID — authorization request URL builder (RFC 6749 §4.1.1 + RFC 7636 + RFC 8707).
 *
 * Query parameters are assembled manually (no `URLSearchParams`) and encoded with
 * `encodeURIComponent` so the output is deterministic and independent of the host
 * runtime's URL polyfill.
 */

import { QuantIdError } from './errors.js';

export interface AuthorizeUrlInput {
  readonly clientId: string;
  readonly redirectUri: string;
  /** Single space-delimited scope string, or an array joined with spaces. */
  readonly scope: string | readonly string[];
  /**
   * Resource indicator(s) (RFC 8707). Each is emitted as a repeated `resource`
   * parameter, e.g. `https://zing.quantmail.in`.
   */
  readonly resource?: string | readonly string[];
  readonly state: string;
  readonly nonce?: string;
  /** S256 challenge produced by {@link createPkcePair} / `codeChallengeS256`. */
  readonly codeChallenge: string;
  readonly prompt?: string;
  /** Authorization endpoint. Takes precedence over `issuer`. */
  readonly authorizationEndpoint?: string;
  /** Convenience: derive `"<issuer>/auth"` when no explicit endpoint is supplied. */
  readonly issuer?: string;
  readonly responseType?: string;
  /** Only S256 is supported; defaults to `S256`. */
  readonly codeChallengeMethod?: 'S256';
  /** Extra parameters appended last (e.g. `login_hint`, `ui_locales`). */
  readonly extraParams?: Readonly<Record<string, string>>;
}

function resolveEndpoint(input: AuthorizeUrlInput): string {
  if (typeof input.authorizationEndpoint === 'string' && input.authorizationEndpoint.length > 0) {
    return input.authorizationEndpoint;
  }
  if (typeof input.issuer === 'string' && input.issuer.length > 0) {
    return `${input.issuer.trim().replace(/\/+$/, '')}/auth`;
  }
  throw new QuantIdError(
    'missing_parameter',
    'buildAuthorizeUrl requires authorizationEndpoint or issuer',
  );
}

function toStringArray(value: string | readonly string[] | undefined): readonly string[] {
  if (value === undefined) return [];
  return typeof value === 'string' ? [value] : value;
}

function requireValue(name: string, value: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new QuantIdError('missing_parameter', `buildAuthorizeUrl requires "${name}"`);
  }
  return value;
}

/**
 * Build a fully-encoded authorization URL.
 *
 * Parameter order is stable: `response_type`, `client_id`, `redirect_uri`, `scope`,
 * `state`, `nonce`, `code_challenge`, `code_challenge_method`, `prompt`, repeated
 * `resource`, then any `extraParams`.
 */
export function buildAuthorizeUrl(input: AuthorizeUrlInput): string {
  const endpoint = resolveEndpoint(input);
  const scope = Array.isArray(input.scope) ? input.scope.join(' ') : input.scope;

  const pairs: Array<[string, string]> = [
    ['response_type', input.responseType ?? 'code'],
    ['client_id', requireValue('clientId', input.clientId)],
    ['redirect_uri', requireValue('redirectUri', input.redirectUri)],
  ];
  if (typeof scope === 'string' && scope.length > 0) {
    pairs.push(['scope', scope]);
  }
  pairs.push(['state', requireValue('state', input.state)]);
  if (input.nonce !== undefined) pairs.push(['nonce', input.nonce]);
  pairs.push(['code_challenge', requireValue('codeChallenge', input.codeChallenge)]);
  pairs.push(['code_challenge_method', input.codeChallengeMethod ?? 'S256']);
  if (input.prompt !== undefined) pairs.push(['prompt', input.prompt]);
  for (const resource of toStringArray(input.resource)) {
    if (resource.length > 0) pairs.push(['resource', resource]);
  }
  if (input.extraParams) {
    for (const [key, value] of Object.entries(input.extraParams)) {
      pairs.push([key, value]);
    }
  }

  const query = pairs
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  const separator = endpoint.includes('?') ? '&' : '?';
  return `${endpoint}${separator}${query}`;
}
