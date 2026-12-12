# `@quant/v1-contract` — QuantOS `/v1` translation contract

Deterministic, offline, dependency-free TypeScript implementation of the
gateway contract that bridges the three caller dialects QuantPlatform `/v1`
serves — **Messages**, **Chat Completions** and **Responses** — onto the
canonical `Conversation` the platform routes through Bifrost.

It is the TypeScript re-expression of the
[`deepseek-ai/deepseek-recipe`](https://github.com/deepseek-ai/deepseek-recipe)
normalizer / renderer, pinned to upstream commit **`935817c66f`**.

> **Oracle precedence.** This package is calibrated against
> `deepseek-ai/deepseek-recipe@935817c66f`. Its fixtures and behavior are
> derived from that commit. If the upstream oracle disagrees with anything
> here, **upstream wins** and this package (types, normalizer, renderer and
> fixtures) is corrected to match it. Every fixture carries
> `"oracleRef": "935817c66f"` to make that contract explicit.

## What it does

| Stage | Function | Guarantee |
| --- | --- | --- |
| Normalize | `normalizePayload(input)` | **Total** over all three dialects. Never throws. Malformed input returns a typed `SafeError` (`INVALID_DIALECT`, `UNSUPPORTED_PART`, `CONTEXT_OVERFLOW`, `INVALID_REQUEST`). Preserves text, images, tool calls, tool results, thinking / `reasoning_effort`, `temperature`, `top_p`, and Chat Completions `prefix` continuation. |
| Budget | `resolveMaxTokens(input)` | Defaults an unset `max_tokens` to **8192**. Rejects `promptTokens + maxTokens > contextLimit` with `CONTEXT_OVERFLOW`. The exact boundary (`===`) is allowed. |
| Render | `renderToDialect(conversation, dialect)` | Renders the canonical conversation back to any of the three dialects, preserving thinking, tools, images and prefix. |
| Route | `toBifrostRequest(conversation, route, maxTokens?, dialect?)` | Emits the Bifrost payload body + headers. References **only** `route.virtualKeyId`; it never contains a raw provider key. |
| Redact | `redactVendorError(raw, requestId)` | Turns any vendor failure into a client-safe `SafeError`. Vendor bodies, keys, stack traces and header dumps are never echoed. |
| Digest | `conversationDigest(conversation)` | Deterministic SHA-256 over the canonical semantic projection, so equal conversations produce identical digests. |

### Determinism, offline by construction

* Token estimation is a **byte-deterministic heuristic** (`ceil(utf8Bytes / 4)`),
  not a tokenizer. There is **no model download, no network call and no
  native dependency**, so CI is fully offline and reproducible.
* `normalizePayload` produces byte-identical JSON and SHA-256 digests across
  runs (covered by `tests/roundtrip.test.ts`).
* Zero runtime dependencies: pure TypeScript + Node 24 standard library only.

## Layout

```
packages/v1-contract/
├─ package.json            # @quant/v1-contract, MIT, type: module, zero deps
├─ tsconfig.json           # NodeNext, strict, noUncheckedIndexedAccess
├─ vitest.config.ts
├─ src/
│  ├─ types.ts             # SPEC §4.3 types (Dialect, Conversation, Part, BifrostRoute, ...)
│  ├─ errors.ts            # SPEC §4.1 error envelope + vendor-error redaction
│  ├─ normalize.ts         # normalizers, budget, token/digest helpers
│  ├─ render.ts            # dialect renderers + toBifrostRequest
│  └─ index.ts             # public surface
├─ tests/
│  ├─ normalize.test.ts    # 6 golden fixtures + total/typed failures
│  ├─ roundtrip.test.ts    # determinism, semantic round-trip, zero-secret scan, redaction
│  └─ budget.test.ts       # 8192 default, CONTEXT_OVERFLOW, exact boundary
└─ fixtures/
   ├─ messages/{basic,tools-thinking}.json
   ├─ chat/{basic,prefix-image}.json
   └─ responses/{basic,tools}.json
```

## Error envelope (SPEC §4.1)

Client-visible codes: `TENANT_BUDGET_EXCEEDED`, `MODEL_NOT_ENTITLED`,
`UPSTREAM_UNAVAILABLE`, `TOOL_TIMEOUT`, `POLICY_DENIED`, `INVALID_REQUEST`.

The normalizer also emits the internal codes `INVALID_DIALECT`,
`UNSUPPORTED_PART` and `CONTEXT_OVERFLOW`; `publicCodeFor()` folds them onto
`INVALID_REQUEST` at the wire boundary (see `statusFor()` for the HTTP status).

`SafeError` is the only error shape that may cross the gateway boundary. It
contains a typed `code`, **fixed neutral prose**, a `requestId`, a `retryable`
flag and an HTTP `status` — never a vendor body or credential.

## Bifrost routing (zero secrets)

`toBifrostRequest` returns a router payload whose only credential reference is
the **virtual key id** (`route.virtualKeyId`), forwarded as the `x-bf-vk`
header. The route table, region pin, OSS digest policy and the enterprise-path
ban are recorded in [`infra/oci/bifrost/CONTRACT.md`](../../infra/oci/bifrost/CONTRACT.md).
`tests/roundtrip.test.ts` scans the serialized Bifrost payload with the
`sk-`, `Bearer`, `AIza` and `ghp_` patterns and asserts none appear.

## Commands

```sh
npm run typecheck   # tsc --noEmit
npm run test        # vitest run
npm run build       # tsc (emits dist/)
```

## License

MIT. Oracle-derived fixtures are attributed to
`deepseek-ai/deepseek-recipe@935817c66f` (MIT, Copyright (c) 2026 DeepSeek).
