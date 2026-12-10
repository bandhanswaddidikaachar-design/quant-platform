# quant-platform

> **Wave:** W0 · **Domains:** pay.quantrinity.in, router.quantrinity.in, api.quantrinity.in

Unified OS Spine (Core SDK, QuantPay, QuantRouter, QuantMemory, QuantSearch, QuantShield, Infra/CI).
Single authoritative QuantID OIDC issuer: `https://id.quantmail.in/oidc` (hosted in `quant-mail`, ADR-024; zero UI apps in `quant-platform`, ADR-031).

## Verified Permissive Open-Source Stack

| Upstream Repository | License | Integration Pattern |
| :--- | :---: | :---: |
| `juspay/hyperswitch` | `Apache-2.0` | `soft-fork` |
| `tigerbeetle/tigerbeetle` | `Apache-2.0` | `sidecar` |
| `formancehq/ledger` | `MIT` | `sidecar` |
| `openmeterio/openmeter` | `Apache-2.0` | `sidecar` |
| `cheaper-inference/omniroute` | `MIT` | `hard-ui-fork` |
| `maximhq/bifrost` | `Apache-2.0` | `soft-fork` |
| `nats-io/nats-server` | `Apache-2.0` | `sidecar` |
| `qdrant/qdrant` | `Apache-2.0` | `sidecar` |
| `meilisearch/meilisearch` | `MIT` | `sidecar` |
| `corazawaf/coraza` | `Apache-2.0` | `sidecar` |
| `openbao/openbao` | `MPL-2.0` | `sidecar` |
| `VictoriaMetrics/VictoriaMetrics` | `Apache-2.0` | `sidecar` |
| `perses/perses` | `Apache-2.0` | `sidecar` |

## Architectural Laws
- **Isolated Database(s):** `quant_identity`, `quant_pay`, `quant_router`, `quant_memory`, `quant_shield`
- **Event Spine Prefix:** `quant.platform.*`
- **Quanty MCP Endpoint:** `/mcp`
- **License Policy:** Strictly permissive (`MIT`, `Apache-2.0`, `BSD-2/3`, isolated `MPL-2.0`). Zero AGPL/GPL.

## @quant/core-sdk

Zero-dependency modules for QuantOS, including the **Quant ID** (QuantMail OIDC) client —
PKCE S256, discovery, token exchange/refresh/revoke, ES256 JWKS verification and a
Node-only CLI loopback receiver. See
[`packages/core-sdk/README.md`](packages/core-sdk/README.md) for API usage (web, Worker,
React Native and CLI) and the `application_type: native` gap.
