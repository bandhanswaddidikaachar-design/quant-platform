# Bifrost routing contract (QuantPlatform `/v1`)

Status: Wave 1B P0 — contract record. Consumer: `@quant/v1-contract`.

This document records how QuantPlatform `/v1` maps caller **aliases** onto
Bifrost **routes**, how virtual keys are assigned, which OSS build is pinned,
and which Bifrost paths are excluded from the soft-fork. Code that implements
the payload side lives in `packages/v1-contract/src/render.ts`
(`toBifrostRequest`) and `src/types.ts` (`BifrostRoute`).

## 1. Alias -> route table shape

Each alias resolves to exactly one route record. The payload handed to Bifrost
carries the upstream model and the virtual-key id; the real provider
credential is resolved by Bifrost per virtual key and never enters the payload.

```
BifrostRoute {
  alias         // stable caller-facing name: quant-fast | quant-reason | ...
  provider      // upstream family: deepseek | openai | anthropic | google | ...
  upstreamModel // exact provider model id pinned by the route
  virtualKeyId  // Bifrost virtual key id (credential reference, NOT a secret)
  region        // provider region pin (e.g. ap-south-1)
  licenseClass  // permissive-oss | restricted-model | self-hosted
  digest?       // pinned image/model digest (see §3)
  fallbacks?    // ordered alias fallbacks if the primary route is unavailable
}
```

The five required aliases:

| Alias | Intent | Typical `provider` / `licenseClass` | Virtual-key rule |
| --- | --- | --- | --- |
| `quant-fast` | low-latency chat | `deepseek` / `permissive-oss` | one `vk_quant_fast_*` per tenant tier |
| `quant-reason` | extended thinking / `reasoning_effort` | `deepseek` / `permissive-oss` | `vk_quant_reason_*` |
| `quant-code` | code generation | `deepseek` / `permissive-oss` | `vk_quant_code_*` |
| `quant-vision` | image-capable turns | `deepseek` / `permissive-oss` | `vk_quant_vision_*` |
| `quant-embed` | embeddings | `self-hosted` or `permissive-oss` | `vk_quant_embed_*` |

The alias names are the contract; the provider/model behind an alias may change
only by updating this table and the route record, never by changing caller
aliases.

## 2. Virtual-key mapping rule

1. **Callers never hold provider keys.** The gateway receives an alias, resolves
   it to a route, and forwards `x-bf-vk: <virtualKeyId>` (plus `x-bf-region`
   and `x-bf-model`). `toBifrostRequest` emits exactly these headers.
2. **One virtual key per (tenant tier, provider).** A tenant is entitled to a
   model by being issued the matching virtual key; entitlement is therefore a
   Bifrost policy decision, not a gateway credential decision.
3. **The virtual key id is the only credential token allowed in the payload.**
   No `apiKey`, `authorization` header, `sk-...`, `Bearer ...`, `AIza...` or
   `ghp_...` material may ever appear in a Bifrost request body or header map.
   This is enforced by `tests/roundtrip.test.ts` (secret-pattern scan).
4. **Rotating a provider key** is a Bifrost-side operation on the virtual key;
   no gateway code or caller changes.
5. **Tenant budget / entitlement failures** surface as the SPEC §4.1 codes
   `TENANT_BUDGET_EXCEEDED` / `MODEL_NOT_ENTITLED`, produced from Bifrost's
   response by `redactVendorError` (never the raw vendor body).

## 3. Pinned-OSS-digest policy (no `ent-` builds)

* The Bifrost soft-fork is pinned to a **specific OSS commit and image digest**
  recorded on each route (`BifrostRoute.digest`).
* Only **OSS (non-`ent-`) builds** may be deployed. Release artefacts whose
  names carry an `ent-` / enterprise tag are rejected by review and by the
  license firewall; they must never be pulled into an OCI image or a route.
* A digest change is a reviewed change to this contract; rolling a new Bifrost
  image without updating the digest here is a contract violation.

## 4. Excluded Bifrost enterprise paths

The following paths exist in the upstream Bifrost tree but are **excluded** from
the QuantOS soft-fork, are never vendored, and are blocked by
`infra/license-firewall.mjs` (the `ee/` + `enterprise/` directory and import
guard). They are listed here as prose, not as directories:

| Excluded path | Why |
| --- | --- |
| `docs/enterprise` | commercial documentation tree |
| `examples/k8s/enterprise` | commercial deployment manifests |
| `ui/app/_fallbacks/enterprise` | commercial UI fallback surface |
| `cli/internal/runtime/notice.go` | commercial license notice path |

Rule: **no `ee/` or `enterprise/` directory, import, or artefact may be added to
`quant-platform`.** The firewall fails closed on any such directory or source
import, and on any `*.ee.*` filename. If upstream code references one of the
paths above, the reference is stripped when the soft-fork is cut — not copied
in and then ignored.

## 5. Enforcement

Run from the `quant-platform` root:

```sh
node infra/license-firewall.mjs --root . --strict-manifests --secret-scan --adr031
```

A passing run is `[PASS] 0 firewall violations.` Any commercial path, UI
dependency, disallowed license, secret in the diff, or unrecorded pin fails the
build closed.
