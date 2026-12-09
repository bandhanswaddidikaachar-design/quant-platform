/**
 * Quant ID — shared structural types.
 *
 * `fetch` is modelled with a minimal structural interface (rather than DOM `Response`
 * / `RequestInit`) so the same module typechecks for Node, Workers, browsers and
 * React Native, and so tests can inject a trivially small fake.
 */

export interface QuantIdRequestInit {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

export interface QuantIdFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

/** Minimal `fetch` contract used throughout the module. */
export type QuantIdFetch = (
  url: string,
  init?: QuantIdRequestInit,
) => Promise<QuantIdFetchResponse>;

/** OpenID Provider metadata returned by `<issuer>/.well-known/openid-configuration`. */
export interface QuantIdProviderMetadata {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly jwks_uri: string;
  readonly userinfo_endpoint?: string;
  readonly introspection_endpoint?: string;
  readonly revocation_endpoint?: string;
  readonly end_session_endpoint?: string;
  readonly response_types_supported?: readonly string[];
  readonly grant_types_supported?: readonly string[];
  readonly code_challenge_methods_supported?: readonly string[];
  readonly scopes_supported?: readonly string[];
  readonly token_endpoint_auth_methods_supported?: readonly string[];
  readonly id_token_signing_alg_values_supported?: readonly string[];
  readonly resource_indicators_supported?: boolean;
  readonly [key: string]: unknown;
}

/** Token endpoint success payload (RFC 6749 §5.1). */
export interface QuantIdTokenResponse {
  readonly access_token: string;
  readonly token_type: string;
  readonly expires_in?: number;
  readonly refresh_token?: string;
  readonly scope?: string;
  readonly id_token?: string;
  readonly [key: string]: unknown;
}

/** A public EC/EC JWK as published in the provider JWKS. */
export interface QuantIdJwk {
  readonly kty: string;
  readonly kid?: string;
  readonly use?: string;
  readonly alg?: string;
  readonly crv?: string;
  readonly x?: string;
  readonly y?: string;
  readonly [key: string]: unknown;
}

export interface QuantIdJwks {
  readonly keys: readonly QuantIdJwk[];
}
