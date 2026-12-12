# QuantOS Bifrost Sidecar (`infra/oci/bifrost/`)

Unmodified Apache-2.0 `maximhq/bifrost` OCI sidecar configuration behind QuantPlatform `/v1` (D4 locked 2026-12-11, SPEC §4.2).

## Hard Invariants

1. **OSS only:** Never use `ent-*` tags or `:latest`. Pin an immutable OSS digest before production deploy (`DECISIONS.md`).
2. **Private ingress only:** `compose.yaml` binds zero host ports (`expose: ["8080"]` on `quant-bifrost-internal`). Only QuantPlatform `/v1` reaches Bifrost.
3. **Zero account pooling (ADR-027):** Official owner-funded API keys only, stored in the spine vault and referenced solely by `x-bf-vk` virtual-key IDs.
4. **Semantic cache off by default:** `semanticCache.enabled: false`. When explicitly enabled per tenant, cache keys are strictly partitioned by `tenantId + workspaceId + modelAlias + promptSha256`.
5. **KVV conformance gate (SPEC §4.8):** No new provider route is enabled in production until a Kimi-Vendor-Verifier conformance run passes for that exact model and endpoint.

## Verification

```bash
docker compose -f infra/oci/bifrost/compose.yaml config --quiet
node --test tests/bifrost/bifrost-harness.test.mjs
node infra/license-firewall.mjs --root . --strict-manifests --secret-scan --adr031
```
