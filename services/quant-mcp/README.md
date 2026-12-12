# quant-mcp — QuantOS MCP Connector Gateway

Zero-external-dependency Node 24 service that sits between Quanty/QuantID and
external MCP connectors. It implements SPEC §4.9 behind the replaceable
first-party `ToolGateway` interface, using the `openclaw/mcporter` pattern:
**register connector → guard destination → exchange QuantID principal for a
single-tool grant → invoke transport → emit redacted audit.**

## Security model

- **SSRF / destination guard** (`src/ssrf-guard.ts`): `https://` only, plus an
  explicit `http://127.0.0.1` fixture opt-in that requires an exact port + path
  prefix. Hosts must be in the connector's `destinationAllowlist` (exact or
  `*.suffix`). Private, loopback, link-local, CGNAT, IPv4-mapped, and cloud
  metadata addresses (`169.254.169.254`, `metadata.google.internal`, `fc00::/7`,
  `fe80::/10`, …) are rejected with typed `SSRF_BLOCKED` /
  `DESTINATION_NOT_ALLOWED` errors **before** the transport is called.
- **QuantID exchange** (`src/token-vault.ts`): verifies HS256 principals
  (`exp`, `sub`, `tenantId`, `scopes`, `jti`), then issues a short-lived
  (`<= 300s`), single-use, single-tool grant (`ai.tools.<tool>`) with a
  single-server audience (`mcp:<serverId>`). Replays return `TOKEN_REPLAYED`.
- **Credential vault**: connector credentials are keyed by
  `(serverId, tenantId)`, used server-side only by the HTTP transport, never
  returned to clients and never logged. Only a one-way fingerprint is exposed.
- **Approval digest**: `write` / `destructive` tools require an approval grant
  bound by SHA-256 to `serverId + toolName + tenantId + sub + arguments`.
  Missing, mismatched, or expired approvals fail closed with
  `APPROVAL_REQUIRED`.
- **Audit redaction**: every audit event passes through `redactAuditRecord()`,
  which strips `Authorization`, `token`, `secret`, `apiKey`, cookies, and
  `Bearer ...` values.

## HTTP API (default `127.0.0.1:4007`)

| Route | Purpose |
| --- | --- |
| `GET /health` | Liveness, connector/tool counts, active grant count |
| `GET /mcp` | Public connector + tool descriptors (no credentials) |
| `POST /mcp/invoke` | `Authorization: Bearer <HS256 principal>` + JSON body |

`POST /mcp/invoke` body:

```json
{
  "serverId": "quant-mail",
  "toolName": "quant.mail.messages.list",
  "arguments": { "folder": "inbox" },
  "targetTenantId": "optional-cross-tenant",
  "approval": { "approvalId": "...", "argumentsDigest": "..." }
}
```

A body-supplied principal is never trusted; identity comes only from the bearer
token. Responses never contain connector credentials or grant handles.

## Transports

- `ReplayMcpTransport` — deterministic offline fixtures from
  `fixtures/connectors.json` (CI default).
- `HttpMcpTransport` — live connector `POST` with a 15s timeout, 2 MiB response
  cap, and **redirects refused** (no SSRF via 30x).

## Scripts

```bash
pnpm --dir services/quant-mcp typecheck   # tsc --noEmit
pnpm --dir services/quant-mcp test        # vitest run
pnpm --dir services/quant-mcp build       # tsc -> dist/
```

Environment: `QUANT_MCP_SIGNING_KEY` (>= 16 bytes) verifies QuantID principals;
`QUANT_MCP_PORT` (default 4007); `QUANT_MCP_TRANSPORT=http` selects the live
transport (default `replay`).

## Fixtures

`fixtures/connectors.json` contains three connectors (`quant-mail`,
`quant-drive`, `quant-local-fixture`) and their replay scripts. It contains **no
credentials**; tests register sentinel credentials at runtime to prove they never
leak into audit events, logs, or HTTP responses.
