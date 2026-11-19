# quant-platform

> **Wave:** W0 · **Domains:** auth.quantrinity.in, pay.quantrinity.in, router.quantrinity.in, api.quantrinity.in

Unified OS Spine (Core SDK, Identity, QuantPay, QuantRouter, QuantMemory, QuantSearch, QuantShield, Infra/CI)

## Verified Permissive Open-Source Stack

| Upstream Repository | License | Integration Pattern |
| :--- | :---: | :---: |
| `ory/kratos` | `Apache-2.0` | `sidecar` |
| `ory/hydra` | `Apache-2.0` | `sidecar` |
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
