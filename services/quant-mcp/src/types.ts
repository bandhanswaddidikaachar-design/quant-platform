// ============================================================================
// QuantOS v3.0 — QuantMCP Connector Gateway Types (SPEC §4.9)
// ============================================================================
//
// First-party, dependency-free contract surface for the `quant-mcp` service.
// It mirrors `@quant/core-sdk` `QuantPrincipal` / `McpToolDefinition` shapes
// (packages/core-sdk/src/auth.ts, packages/core-sdk/src/mcp.ts) so the gateway
// stays wire-compatible without adding a runtime dependency on the SDK.
//
// `ToolGateway` is the replaceable first-party interface behind which the
// upstream `openclaw/mcporter`-style connector runtime sits (PLAN §3.2 C1).

export type McpRiskLevel = 'read' | 'write' | 'destructive';

export interface McpToolSchemaProperty {
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  readonly description?: string;
  readonly enum?: readonly (string | number)[];
  readonly items?: Readonly<Record<string, unknown>>;
}

export interface McpToolInputSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, McpToolSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface McpToolDefinition {
  /** Namespaced tool identifier, e.g. `quant.mail.messages.list` */
  readonly name: string;
  /** Human-readable description surfaced by `GET /mcp` */
  readonly description: string;
  /** Risk classification enforcing scope + approval controls */
  readonly riskLevel: McpRiskLevel;
  /** Scopes that must be present on the caller's QuantID principal */
  readonly requiredScopes: readonly string[];
  /** Strict JSON Schema describing tool arguments */
  readonly inputSchema: McpToolInputSchema;
  /** Force an Approval Card even for `write` tools (destructive always requires one) */
  readonly requiresApprovalCard?: boolean;
  /** Whether repeated invocation with the same arguments is safe */
  readonly idempotent?: boolean;
}

/** Strict loopback fixture opt-in; REQUIRES matching port + path prefix. */
export interface LoopbackFixturePolicy {
  readonly port: number;
  readonly pathPrefix: string;
}

export interface McpServerRegistration {
  /** Stable connector identifier, e.g. `quant-mail` */
  readonly serverId: string;
  /** Connector base URL. Must be `https://`, or `http://127.0.0.1` for fixtures. */
  readonly baseUrl: string;
  /** Explicit hostname allowlist for this connector (exact or `*.suffix`) */
  readonly destinationAllowlist: readonly string[];
  /** Tools exposed by the connector */
  readonly tools: readonly McpToolDefinition[];
  /** Opt-in loopback fixture mode (local tests / offline replay only) */
  readonly allowLoopbackFixture?: boolean;
  /** Strict loopback binding used when `allowLoopbackFixture` is true */
  readonly loopbackFixture?: LoopbackFixturePolicy;
}

/** QuantID principal — structural mirror of `@quant/core-sdk` `QuantPrincipal`. */
export interface QuantPrincipal {
  readonly sub: string;
  readonly tenantId: string;
  readonly scopes: readonly string[];
  readonly email?: string;
  readonly did?: string;
  readonly roles?: readonly string[];
  readonly iss: string;
  readonly aud: string | readonly string[];
  readonly iat: number;
  readonly exp: number;
  readonly nbf?: number;
  readonly jti: string;
  readonly kid?: string;
}

export interface SignPrincipalInput {
  readonly sub: string;
  readonly tenantId: string;
  readonly scopes: readonly string[];
  readonly email?: string;
  readonly roles?: readonly string[];
  readonly iss?: string;
  readonly aud?: string | readonly string[];
  readonly jti?: string;
  readonly ttlSeconds?: number;
}

export type McpErrorCode =
  | 'INVALID_PRINCIPAL'
  | 'INVALID_TOKEN'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_REPLAYED'
  | 'INSUFFICIENT_SCOPE'
  | 'TENANT_MISMATCH'
  | 'UNKNOWN_SERVER'
  | 'UNKNOWN_TOOL'
  | 'SSRF_BLOCKED'
  | 'DESTINATION_NOT_ALLOWED'
  | 'APPROVAL_REQUIRED'
  | 'CREDENTIAL_NOT_FOUND'
  | 'TRANSPORT_ERROR'
  | 'INVALID_REQUEST'
  | 'CONFIG_ERROR';

export const MCP_ERROR_STATUS: Readonly<Record<McpErrorCode, number>> = Object.freeze({
  INVALID_PRINCIPAL: 401,
  INVALID_TOKEN: 401,
  TOKEN_EXPIRED: 401,
  TOKEN_REPLAYED: 401,
  INSUFFICIENT_SCOPE: 403,
  TENANT_MISMATCH: 403,
  UNKNOWN_SERVER: 404,
  UNKNOWN_TOOL: 404,
  SSRF_BLOCKED: 403,
  DESTINATION_NOT_ALLOWED: 403,
  APPROVAL_REQUIRED: 403,
  CREDENTIAL_NOT_FOUND: 403,
  TRANSPORT_ERROR: 502,
  INVALID_REQUEST: 400,
  CONFIG_ERROR: 500,
});

/**
 * Typed, fail-closed gateway error. Messages and details NEVER carry caller
 * tokens or connector credentials; they are safe to serialize to HTTP clients.
 */
export class McpError extends Error {
  public readonly code: McpErrorCode;
  public readonly statusCode: number;
  public readonly details?: Readonly<Record<string, unknown>>;

  constructor(code: McpErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'McpError';
    this.code = code;
    this.statusCode = MCP_ERROR_STATUS[code];
    this.details = details ? Object.freeze({ ...details }) : undefined;
  }
}

export function isMcpError(value: unknown): value is McpError {
  return value instanceof McpError;
}

/** Wire-safe error envelope for `POST /mcp/invoke` responses. */
export function toWireError(err: unknown): {
  readonly statusCode: number;
  readonly body: { readonly error: { readonly code: string; readonly message: string } };
} {
  if (err instanceof McpError) {
    return {
      statusCode: err.statusCode,
      body: { error: { code: err.code, message: err.message } },
    };
  }
  return {
    statusCode: 500,
    body: { error: { code: 'INTERNAL_ERROR', message: 'Unexpected gateway error' } },
  };
}

// ----------------------------------------------------------------------------
// QuantID single-tool-scoped grants
// ----------------------------------------------------------------------------

/** Short-lived grant: one tenant, one server audience, one `ai.tools.<tool>` scope. */
export interface ToolGrant {
  /** Opaque, high-entropy grant handle (single use) */
  readonly token: string;
  /** Unique grant id used for replay detection */
  readonly jti: string;
  readonly sub: string;
  readonly tenantId: string;
  readonly serverId: string;
  readonly toolName: string;
  /** Always `ai.tools.<toolName>` */
  readonly scope: string;
  /** Single-server audience: `mcp:<serverId>` */
  readonly audience: string;
  /** Unix seconds */
  readonly issuedAt: number;
  /** Unix seconds (TTL clamped to <= 300s) */
  readonly expiresAt: number;
}

export interface GrantExpectation {
  readonly serverId: string;
  readonly toolName: string;
  readonly tenantId: string;
  readonly sub: string;
}

// ----------------------------------------------------------------------------
// Connector credentials (server-side only — never serialized to clients)
// ----------------------------------------------------------------------------

export interface ConnectorCredential {
  readonly headerName: string;
  readonly headerValue: string;
}

export interface ConnectorCredentialSummary {
  readonly serverId: string;
  readonly tenantId: string;
  readonly headerName: string;
  readonly fingerprint: string;
}

// ----------------------------------------------------------------------------
// Approvals (digest-bound to tool + arguments + tenant + principal)
// ----------------------------------------------------------------------------

export interface ToolApprovalGrant {
  readonly approvalId: string;
  readonly toolName: string;
  readonly serverId: string;
  readonly sub: string;
  readonly tenantId: string;
  /** SHA-256 hex over the stable canonical approval payload */
  readonly argumentsDigest: string;
  readonly approvedBy: string;
  readonly approvedAt: string;
  readonly expiresAt: string;
  /** HMAC-SHA256 signature proving server-side approval issuance */
  readonly signature: string;
}

// ----------------------------------------------------------------------------
// Transport (pluggable record/replay + live HTTP)
// ----------------------------------------------------------------------------

export interface McpTransportResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface McpTransportRequest {
  readonly serverId: string;
  /** Registered connector base URL */
  readonly baseUrl: string;
  /** Guarded absolute target URL actually contacted */
  readonly targetUrl: string;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly grant: ToolGrant;
  /** Internal only; never logged. Absent in replay mode. */
  readonly credential?: ConnectorCredential;
}

export interface McpTransport {
  /** `replay` = offline fixtures; `http` = live connector */
  readonly kind: 'replay' | 'http';
  send(request: McpTransportRequest): Promise<McpTransportResponse>;
  close?(): void | Promise<void>;
}

// ----------------------------------------------------------------------------
// Gateway request/result + audit
// ----------------------------------------------------------------------------

export interface McpInvokeRequest {
  readonly serverId: string;
  readonly toolName: string;
  /** Verified QuantID principal; mutually exclusive with `grantToken` */
  readonly principal?: QuantPrincipal | null;
  /** Pre-issued single-tool grant (already exchanged by the caller's edge) */
  readonly grantToken?: string;
  readonly arguments?: Readonly<Record<string, unknown>>;
  /** Cross-tenant target; requires `platform:cross-tenant` and a credential */
  readonly targetTenantId?: string;
  /** Explicit target override; ALWAYS re-validated by the SSRF/destination guard */
  readonly targetUrl?: string;
  /** Required for `write` / `destructive` / `requiresApprovalCard` tools */
  readonly approval?: ToolApprovalGrant;
}

export interface McpAuditEvent {
  readonly eventId: string;
  readonly type: 'mcp.tool.invocation';
  readonly serverId: string;
  readonly toolName: string;
  readonly riskLevel: McpRiskLevel | 'unknown';
  readonly tenantId: string;
  readonly sub: string;
  readonly decision: 'allow' | 'deny';
  readonly errorCode?: McpErrorCode;
  readonly targetHost: string;
  /** SHA-256 of canonical arguments; never raw arguments */
  readonly argumentsDigest: string;
  readonly durationMs: number;
  readonly at: string;
}

export interface McpInvokeSuccess {
  readonly ok: true;
  readonly serverId: string;
  readonly toolName: string;
  readonly riskLevel: McpRiskLevel;
  readonly status: number;
  readonly result: unknown;
  readonly auditEvent: McpAuditEvent;
}

export type McpInvokeOutcome =
  | McpInvokeSuccess
  | {
      readonly ok: false;
      readonly error: {
        readonly code: McpErrorCode;
        readonly message: string;
        readonly statusCode: number;
      };
      readonly auditEvent: McpAuditEvent;
    };

/** Replaceable first-party gateway interface (SPEC §4.9). */
export interface ToolGateway {
  invoke(request: McpInvokeRequest): Promise<McpInvokeSuccess>;
  invokeSafe(request: McpInvokeRequest): Promise<McpInvokeOutcome>;
  listServers(): readonly PublicMcpServerDescriptor[];
  registerServer(registration: McpServerRegistration): void;
}

export interface PublicMcpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly riskLevel: McpRiskLevel;
  readonly requiredScopes: readonly string[];
  readonly requiresApprovalCard: boolean;
  readonly inputSchema: McpToolInputSchema;
}

export interface PublicMcpServerDescriptor {
  readonly serverId: string;
  readonly baseUrl: string;
  readonly tools: readonly PublicMcpToolDescriptor[];
}

// ----------------------------------------------------------------------------
// Offline fixture file (`fixtures/connectors.json`)
// ----------------------------------------------------------------------------

export interface ReplayScript {
  readonly status: number;
  readonly body: unknown;
}

export interface ConnectorFixtureTool extends McpToolDefinition {
  readonly replay: ReplayScript;
}

export interface ConnectorFixtureServer {
  readonly serverId: string;
  readonly baseUrl: string;
  readonly destinationAllowlist: readonly string[];
  readonly allowLoopbackFixture?: boolean;
  readonly loopbackFixture?: LoopbackFixturePolicy;
  readonly tools: readonly ConnectorFixtureTool[];
}

export interface ConnectorFixtureFile {
  readonly version: 1;
  readonly description?: string;
  readonly servers: readonly ConnectorFixtureServer[];
}
