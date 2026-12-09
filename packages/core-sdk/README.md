# @quant/core-sdk

QuantOS v3.0 Core Platform SDK — design tokens, registry, NATS CloudEvents,
Quanty MCP policy engine, HS256 QuantPrincipal auth, and the Quant ID (QuantMail
OIDC) client.

## Quant ID (OIDC) client

A zero-dependency OpenID Connect client for **Quant ID** (the QuantMail provider,
`panva/oidc-provider`). It uses only `globalThis.crypto.subtle` and `fetch`, so the
same code runs on Node 22, Cloudflare Workers, browsers and React Native (with a
WebCrypto polyfill).

Import it from the dedicated subpath so it stays free of Node built-ins:

```ts
import {
  // PKCE + CSPRNG
  createPkcePair, codeChallengeS256, generateState, generateNonce,
  // discovery + authorize
  discover, buildAuthorizeUrl, DEFAULT_QUANT_ID_ISSUER,
  // tokens
  exchangeCode, refresh, revoke,
  // verification
  createJwksVerifier, QuantIdError,
} from '@quant/core-sdk/quant-id';
```

The Node-only loopback receiver lives in its own subpath:

```ts
import { createLoopbackReceiver } from '@quant/core-sdk/quant-id/loopback';
```

### Provider contract

- Issuer default `https://id.quantmail.in/oidc` — **always configurable, never hard-required**.
- Discovery: `<issuer>/.well-known/openid-configuration` (issuer-match enforced).
- Signing: **ES256 only** (EC P-256, `kid` = JWK thumbprint). `none`, `HS*` and every
  non-ES256 `alg` are rejected before any key lookup.
- PKCE: **S256 required** for all public clients.
- Scopes: `openid offline_access email profile`.
- Resource indicators (RFC 8707): access tokens are ES256 JWTs whose `aud` is the
  resource, e.g. `https://zing.quantmail.in` (`zing.post`, `zing.read`),
  `https://mail.quantmail.in` (`mail.send`, `mail.read`), `https://git.quantrinity.in`
  (`git.repo`).
- Introspection and revocation are enabled on the provider (`revoke` is implemented here).
- ID-token claims: `sub`, `email`, `email_verified`, `name`, `preferred_username`.

### Web (server-rendered app)

```ts
import {
  buildAuthorizeUrl, createJwksVerifier, createPkcePair, discover,
  exchangeCode, generateNonce, generateState,
} from '@quant/core-sdk/quant-id';

const issuer = process.env.QUANT_ID_ISSUER ?? 'https://id.quantmail.in/oidc';
const clientId = 'quant-web';
const redirectUri = 'https://app.example/auth/callback';

// 1) Begin login: persist verifier/state/nonce in the session, then redirect.
const meta = await discover(issuer);
const pkce = await createPkcePair();
const state = generateState();
const nonce = generateNonce();
const authorizeUrl = buildAuthorizeUrl({
  authorizationEndpoint: meta.authorization_endpoint,
  clientId,
  redirectUri,
  scope: 'openid offline_access email profile',
  resource: ['https://mail.quantmail.in', 'https://zing.quantmail.in'],
  state,
  nonce,
  codeChallenge: pkce.challenge,
  prompt: 'consent',
});
// session.set({ verifier: pkce.verifier, state, nonce });

// 2) Callback: verify state, exchange the code (public client + PKCE), verify id_token.
const tokens = await exchangeCode(
  {
    tokenEndpoint: meta.token_endpoint,
    code: callbackCode,
    redirectUri,
    codeVerifier: session.verifier,
    resource: ['https://mail.quantmail.in'],
  },
  { clientAuth: { type: 'none', clientId } },
);

const verifier = createJwksVerifier(issuer);
const claims = await verifier.verifyIdToken(tokens.id_token!, {
  audience: clientId,
  nonce: session.nonce,
});
```

Confidential clients can pass
`{ type: 'client_secret_basic', clientId, clientSecret }` or
`{ type: 'client_secret_post', clientId, clientSecret }` as `clientAuth`.

### Cloudflare Worker resource server

Verify a bearer access token offline against the cached JWKS. `fetch` and
`crypto.subtle` are Worker globals, so no options are required.

```ts
import { createJwksVerifier, QuantIdError } from '@quant/core-sdk/quant-id';

const verifier = createJwksVerifier('https://id.quantmail.in/oidc');

export default {
  async fetch(request: Request): Promise<Response> {
    const header = request.headers.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    try {
      const claims = await verifier.verifyAccessToken(token, {
        audience: 'https://zing.quantmail.in',
        requiredScopes: ['zing.post'],
      });
      return Response.json({ sub: claims.sub, email: claims.email });
    } catch (error) {
      if (error instanceof QuantIdError) {
        const status = error.code === 'insufficient_scope' ? 403 : 401;
        return new Response(error.code, { status });
      }
      throw error;
    }
  },
};
```

### React Native / Expo

Install a WebCrypto polyfill that provides `globalThis.crypto.subtle` (for example
`react-native-quick-crypto`), then use the same API. Native apps use a custom-scheme
redirect with `expo-web-browser`, not the loopback receiver.

```ts
import { install } from 'react-native-quick-crypto';
install(); // installs globalThis.crypto.subtle

import * as WebBrowser from 'expo-web-browser';
import {
  buildAuthorizeUrl, createPkcePair, discover, exchangeCode, generateNonce, generateState,
} from '@quant/core-sdk/quant-id';

const redirectUri = 'quantapp://auth/callback';
const meta = await discover(issuer);
const pkce = await createPkcePair();
const state = generateState();
const nonce = generateNonce();
const url = buildAuthorizeUrl({
  authorizationEndpoint: meta.authorization_endpoint,
  clientId: 'quant-native',
  redirectUri,
  scope: 'openid offline_access email profile',
  state,
  nonce,
  codeChallenge: pkce.challenge,
});

const result = await WebBrowser.openAuthSessionAsync(url, redirectUri);
// Parse `result.url` for `code` + `state`, check state, then exchange with PKCE.
```

### CLI loopback (desktop / command line)

`createLoopbackReceiver()` binds `127.0.0.1:0`, returns
`http://127.0.0.1:<port>/callback`, validates `state`, serves a minimal success page,
and closes the server.

```ts
import { createLoopbackReceiver } from '@quant/core-sdk/quant-id/loopback';
import {
  buildAuthorizeUrl, createPkcePair, discover, exchangeCode, generateNonce, revoke,
} from '@quant/core-sdk/quant-id';

const receiver = await createLoopbackReceiver({ timeoutMs: 120_000 });
const pkce = await createPkcePair();
const nonce = generateNonce();
const meta = await discover(issuer);

const url = buildAuthorizeUrl({
  authorizationEndpoint: meta.authorization_endpoint,
  clientId: 'quant-cli',
  redirectUri: receiver.redirectUri,
  scope: 'openid offline_access email profile',
  state: receiver.state,
  nonce,
  codeChallenge: pkce.challenge,
});
console.log('Open this URL to sign in:\n' + url);

const { code } = await receiver.waitForCode();
const tokens = await exchangeCode(
  {
    tokenEndpoint: meta.token_endpoint,
    code,
    redirectUri: receiver.redirectUri,
    codeVerifier: pkce.verifier,
  },
  { clientAuth: { type: 'none', clientId: 'quant-cli' } },
);

// Sign out: revoke the refresh token.
await revoke(
  {
    revocationEndpoint: meta.revocation_endpoint!,
    token: tokens.refresh_token!,
    tokenTypeHint: 'refresh_token',
  },
  { clientAuth: { type: 'none', clientId: 'quant-cli' } },
);
```

### Registering a CLI client (`application_type: native`)

A **random-port loopback** redirect is accepted by `oidc-provider` only for clients whose
metadata sets `application_type: "native"`; the library then ignores the port. Quant ID
(`quantrinitylab/quant-mail` PR #3) derives `native` for any client whose redirect URIs
are custom-scheme or http loopback, so register the CLI client with a port-less
`http://127.0.0.1/callback` redirect and `token_endpoint_auth_method: "none"` (PKCE S256).
Native apps using a fixed custom-scheme redirect work the same way.
