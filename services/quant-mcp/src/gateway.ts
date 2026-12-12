// ============================================================================
// QuantOS v3.0 — QuantMCP Tool Gateway + Connector Registry + Transports
// ============================================================================
//
// Implements the SPEC §4.9 `ToolGateway` interface behind which the
// `openclaw/mcporter` connector pattern is replaceable.
//
// EXECUTION ORDER (every step fail-closed):
//   1. principal present + shape valid
//   2. server registered / tool registered  -> UNKNOWN_SERVER / UNKNOWN_TOOL
//   3. tenant isolation                      -> TENANT_MISMATCH
//   4. required scopes on principal          -> INSUFFICIENT_SCOPE
//   5. SSRF + destination allowlist          -> SSRF_BLOCKED / DESTINATION_NOT_ALLOWED
//   6. digest-bound approval for write/destructive -> APPROVAL_REQUIRED
//   7. single-use QuantID grant exchange      -> INVALID_PRINCIPAL / TOKEN_REPLAYED
//   8. connector credential lookup (server-side only)
//   9. transport send (replay fixture OR live HTTP, redirects refused)
//
// The transport is invoked ONLY after steps 1-8 pass, so SSRF attempts and
// policy denials provably never reach the network.

import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  McpError,
  type ConnectorCredential,
  type ConnectorFixtureFile,
  type ConnectorFixtureServer,
  type LoopbackFixturePolicy,
  type McpAuditEvent,
  type McpInvokeOutcome,
  type McpInvokeRequest,
  type McpInvokeSuccess,
  type McpRiskLevel,
  type McpServerRegistration,
  type McpToolDefinition,
  type McpTransport,
  type McpTransportRequest,
  type McpTransportResponse,
  type PublicMcpServerDescriptor,
  type QuantPrincipal,
  type ReplayScript,
  type ToolApprovalGrant,
  type ToolGateway,
  type ToolGrant,
} from './types.js';
import { assertDestinationAllowed, describeTargetHost } from './ssrf-guard.js';
import {
  QuantIdTokenVault,
  findMissingScopes,
  hasMatchingScope,
  redactAuditRecord,
} from './token-vault.js';

export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TOOL_NAME_RE = /^[a-z][a-z0-9._-]{2,95}$/;
const SERVER_ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const AUDIT_LOG_LIMIT = 1000;
const CROSS_TENANT_SCOPE = 'platform:cross-tenant';

// ----------------------------------------------------------------------------
// Canonical hashing (approval digest binding)
// ----------------------------------------------------------------------------

function canonicalValue(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[DEPTH_LIMIT]';
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((entry) => canonicalValue(entry, depth + 1));
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = canonicalValue(record[key], depth + 1);
  }
  return sorted;
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function computeArgumentsDigest(
  args: Readonly<Record<string, unknown>> | undefined,
): string {
  return sha256Hex(stableStringify(args ?? {}));
}

/**
 * Canonical, digest-bound approval payload. A valid approval must reference the
 * exact server + tool + tenant + principal + arguments.
 */
export interface ApprovalDigestInput {
  readonly serverId: string;
  readonly toolName: string;
  readonly tenantId: string;
  readonly sub: string;
  readonly arguments: Readonly<Record<string, unknown>> | undefined;
}

export function computeApprovalDigest(input: ApprovalDigestInput): string {
  return sha256Hex(
    stableStringify({
      v: 1,
      serverId: input.serverId,
      toolName: input.toolName,
      tenantId: input.tenantId,
      sub: input.sub,
      arguments: canonicalValue(input.arguments ?? {}),
    }),
  );
}

export function signToolApproval(
  grant: Omit<ToolApprovalGrant, 'signature'>,
  signingKey: string | Buffer,
): ToolApprovalGrant {
  const canonical = stableStringify({
    v: 1,
    approvalId: grant.approvalId,
    serverId: grant.serverId,
    toolName: grant.toolName,
    sub: grant.sub,
    tenantId: grant.tenantId,
    argumentsDigest: grant.argumentsDigest,
    approvedBy: grant.approvedBy,
    approvedAt: grant.approvedAt,
    expiresAt: grant.expiresAt,
  });
  const signature = createHmac('sha256', signingKey).update(canonical, 'utf8').digest('hex');
  return { ...grant, signature };
}

// ----------------------------------------------------------------------------
// Offline fixture loading (record/replay for CI)
// ----------------------------------------------------------------------------

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new McpError('CONFIG_ERROR', `${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function asStringArray(value: unknown, label: string, allowEmpty = false): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new McpError('CONFIG_ERROR', `${label} must be a string array`);
  }
  const strings = value as string[];
  if (!allowEmpty && strings.length === 0) {
    throw new McpError('CONFIG_ERROR', `${label} must not be empty`);
  }
  return strings;
}

function parseLoopback(value: unknown): LoopbackFixturePolicy | undefined {
  if (value === undefined) return undefined;
  const record = asRecord(value, 'loopbackFixture');
  const port = record['port'];
  const pathPrefix = record['pathPrefix'];
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new McpError('CONFIG_ERROR', 'loopbackFixture.port must be a valid TCP port');
  }
  if (typeof pathPrefix !== 'string' || !pathPrefix.startsWith('/')) {
    throw new McpError('CONFIG_ERROR', 'loopbackFixture.pathPrefix must start with "/"');
  }
  return Object.freeze({ port, pathPrefix });
}

function parseTool(raw: unknown): McpToolDefinition & { readonly replay?: ReplayScript } {
  const record = asRecord(raw, 'tool');
  const name = record['name'];
  if (typeof name !== 'string' || !TOOL_NAME_RE.test(name)) {
    throw new McpError('CONFIG_ERROR', `Invalid tool name "${String(name)}"`);
  }
  const description = typeof record['description'] === 'string' ? record['description'] : name;
  const riskLevel = record['riskLevel'];
  if (riskLevel !== 'read' && riskLevel !== 'write' && riskLevel !== 'destructive') {
    throw new McpError('CONFIG_ERROR', `Invalid riskLevel for tool "${name}"`);
  }
  const requiredScopes = asStringArray(record['requiredScopes'], `${name}.requiredScopes`);

  let inputSchema: McpToolDefinition['inputSchema'];
  const rawSchema = record['inputSchema'];
  if (rawSchema === undefined) {
    inputSchema = { type: 'object', properties: {} };
  } else {
    const schema = asRecord(rawSchema, `${name}.inputSchema`);
    if (schema['type'] !== 'object') {
      throw new McpError('CONFIG_ERROR', `${name}.inputSchema.type must be "object"`);
    }
    const properties = schema['properties'];
    if (properties !== undefined && (typeof properties !== 'object' || properties === null)) {
      throw new McpError('CONFIG_ERROR', `${name}.inputSchema.properties must be an object`);
    }
    inputSchema = {
      type: 'object',
      properties: (properties as Record<string, never> | undefined) ?? {},
      ...(Array.isArray(schema['required'])
        ? { required: schema['required'] as string[] }
        : {}),
      ...(typeof schema['additionalProperties'] === 'boolean'
        ? { additionalProperties: schema['additionalProperties'] }
        : {}),
    };
  }

  let replay: ReplayScript | undefined;
  if (record['replay'] !== undefined) {
    const rawReplay = asRecord(record['replay'], `${name}.replay`);
    const status = rawReplay['status'];
    if (typeof status !== 'number' || !Number.isInteger(status)) {
      throw new McpError('CONFIG_ERROR', `${name}.replay.status must be an integer`);
    }
    replay = Object.freeze({ status, body: rawReplay['body'] });
  }

  return Object.freeze({
    name,
    description,
    riskLevel,
    requiredScopes: Object.freeze(requiredScopes),
    inputSchema,
    ...(record['requiresApprovalCard'] === true ? { requiresApprovalCard: true } : {}),
    ...(record['idempotent'] === true ? { idempotent: true } : {}),
    ...(replay !== undefined ? { replay } : {}),
  });
}

function parseServer(raw: unknown): ConnectorFixtureServer {
  const record = asRecord(raw, 'server');
  const serverId = record['serverId'];
  if (typeof serverId !== 'string' || !SERVER_ID_RE.test(serverId)) {
    throw new McpError('CONFIG_ERROR', `Invalid serverId "${String(serverId)}"`);
  }
  const baseUrl = record['baseUrl'];
  if (typeof baseUrl !== 'string') {
    throw new McpError('CONFIG_ERROR', `${serverId}.baseUrl must be a string`);
  }
  const destinationAllowlist = asStringArray(
    record['destinationAllowlist'],
    `${serverId}.destinationAllowlist`,
  );
  const rawTools = record['tools'];
  if (!Array.isArray(rawTools) || rawTools.length === 0) {
    throw new McpError('CONFIG_ERROR', `${serverId}.tools must be a non-empty array`);
  }
  const tools = rawTools.map(parseTool);
  const loopbackFixture = parseLoopback(record['loopbackFixture']);

  return Object.freeze({
    serverId,
    baseUrl,
    destinationAllowlist: Object.freeze(destinationAllowlist),
    ...(record['allowLoopbackFixture'] === true ? { allowLoopbackFixture: true } : {}),
    ...(loopbackFixture !== undefined ? { loopbackFixture } : {}),
    tools: tools.map((tool) => {
      if (tool.replay === undefined) {
        throw new McpError(
          'CONFIG_ERROR',
          `Fixture tool "${serverId}/${tool.name}" is missing a replay script`,
        );
      }
      return tool as ConnectorFixtureServer['tools'][number];
    }),
  });
}

export function parseConnectorFixture(raw: unknown): ConnectorFixtureFile {
  const record = asRecord(raw, 'connector fixture');
  if (record['version'] !== 1) {
    throw new McpError('CONFIG_ERROR', 'Connector fixture version must be 1');
  }
  const rawServers = record['servers'];
  if (!Array.isArray(rawServers) || rawServers.length === 0) {
    throw new McpError('CONFIG_ERROR', 'Connector fixture must contain servers[]');
  }
  return Object.freeze({
    version: 1,
    ...(typeof record['description'] === 'string'
      ? { description: record['description'] }
      : {}),
    servers: rawServers.map(parseServer),
  });
}

/** Locate + parse `fixtures/connectors.json` (src or dist layouts). */
export function loadConnectorFixture(filePath?: string): ConnectorFixtureFile {
  const candidates: string[] = [];
  if (filePath !== undefined) candidates.push(filePath);
  candidates.push(path.resolve(process.cwd(), 'fixtures/connectors.json'));
  candidates.push(fileURLToPath(new URL('../fixtures/connectors.json', import.meta.url)));
  candidates.push(fileURLToPath(new URL('../../fixtures/connectors.json', import.meta.url)));

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(candidate, 'utf8'));
    } catch (err) {
      throw new McpError('CONFIG_ERROR', 'Unable to parse connector fixture JSON');
    }
    return parseConnectorFixture(parsed);
  }
  throw new McpError(
    'CONFIG_ERROR',
    'Connector fixture not found (expected fixtures/connectors.json)',
  );
}

// ----------------------------------------------------------------------------
// Replay transport
// ----------------------------------------------------------------------------

export class ReplayMcpTransport implements McpTransport {
  public readonly kind = 'replay' as const;
  private readonly scripts = new Map<string, ReplayScript>();

  constructor(fixture: ConnectorFixtureFile) {
    for (const server of fixture.servers) {
      for (const tool of server.tools) {
        this.scripts.set(`${server.serverId}\u0000${tool.name}`, tool.replay);
      }
    }
  }

  public async send(request: McpTransportRequest): Promise<McpTransportResponse> {
    const script = this.scripts.get(`${request.serverId}\u0000${request.toolName}`);
    if (script === undefined) {
      throw new McpError(
        'TRANSPORT_ERROR',
        `No replay script for ${request.serverId}/${request.toolName}`,
      );
    }
    // Deep-clone so callers can never mutate the fixture.
    const body: unknown = JSON.parse(JSON.stringify(script.body ?? null)) as unknown;
    return Object.freeze({ status: script.status, body });
  }
}

// ----------------------------------------------------------------------------
// Live HTTP transport (zero external deps; redirects refused)
// ----------------------------------------------------------------------------

export interface HttpMcpTransportOptions {
  readonly timeoutMs?: number;
}

export class HttpMcpTransport implements McpTransport {
  public readonly kind = 'http' as const;
  private readonly timeoutMs: number;

  constructor(options: HttpMcpTransportOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  public send(request: McpTransportRequest): Promise<McpTransportResponse> {
    const url = new URL(request.targetUrl);
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id: request.grant.jti,
      method: 'tools/call',
      params: {
        name: request.toolName,
        arguments: request.arguments,
      },
    });
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': 'quant-mcp/3.0.0',
      'x-quant-tool': request.toolName,
      'x-quant-grant-jti': request.grant.jti,
    };
    if (request.credential !== undefined) {
      headers[request.credential.headerName] = request.credential.headerValue;
    }

    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;

    return new Promise<McpTransportResponse>((resolve, reject) => {
      const req = send(
        url,
        { method: 'POST', headers, timeout: this.timeoutMs },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            res.resume();
            reject(
              new McpError('DESTINATION_NOT_ALLOWED', 'Connector redirects are not followed'),
            );
            return;
          }

          const chunks: Buffer[] = [];
          let bytes = 0;
          res.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > MAX_RESPONSE_BYTES) {
              req.destroy(new Error('response too large'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let body: unknown = text;
            if (text.trim().length > 0) {
              try {
                body = JSON.parse(text) as unknown;
              } catch {
                body = text;
              }
            }
            resolve(Object.freeze({ status, body }));
          });
          res.on('error', () => {
            reject(new McpError('TRANSPORT_ERROR', 'Connector response stream failed'));
          });
        },
      );

      req.on('timeout', () => {
        req.destroy(new Error('timeout'));
      });
      req.on('error', () => {
        reject(new McpError('TRANSPORT_ERROR', 'Connector request failed'));
      });
      req.end(payload);
    });
  }
}

// ----------------------------------------------------------------------------
// Gateway
// ----------------------------------------------------------------------------

export interface McpToolGatewayOptions {
  readonly vault?: QuantIdTokenVault;
  /** Required when `vault` is omitted (>= 16 bytes) */
  readonly signingKey?: string | Buffer;
  readonly fixture?: ConnectorFixtureFile;
  readonly fixturePath?: string;
  readonly transport?: McpTransport;
  /** Defaults to true for the live HTTP transport, false for replay */
  readonly requireConnectorCredential?: boolean;
  readonly now?: () => number;
  readonly auditSink?: (event: McpAuditEvent) => void;
}

interface AttemptContext {
  readonly startedMs: number;
  readonly request: McpInvokeRequest;
  registration?: McpServerRegistration;
  tool?: McpToolDefinition;
  tenantId: string;
  sub: string;
}

function basicPrincipalUsable(principal: unknown): principal is QuantPrincipal {
  if (typeof principal !== 'object' || principal === null) return false;
  const candidate = principal as Partial<QuantPrincipal>;
  return (
    typeof candidate.sub === 'string' &&
    candidate.sub.trim().length > 0 &&
    typeof candidate.tenantId === 'string' &&
    candidate.tenantId.trim().length > 0 &&
    Array.isArray(candidate.scopes)
  );
}

export class McpToolGateway implements ToolGateway {
  private readonly vault: QuantIdTokenVault;
  private readonly approvalSigningKey: string | Buffer;
  private readonly transport: McpTransport;
  private readonly requireCredential: boolean;
  private readonly nowMs: () => number;
  private readonly auditSink?: (event: McpAuditEvent) => void;
  private readonly servers = new Map<string, McpServerRegistration>();
  private readonly usedApprovalIds = new Set<string>();
  private readonly auditEvents: McpAuditEvent[] = [];

  constructor(options: McpToolGatewayOptions) {
    if (options.vault === undefined && options.signingKey === undefined) {
      throw new McpError(
        'CONFIG_ERROR',
        'QuantID signing key or vault is required (fail-closed)',
      );
    }
    this.vault =
      options.vault ??
      new QuantIdTokenVault({
        signingKey: options.signingKey as string | Buffer,
        ...(options.now !== undefined ? { now: options.now } : {}),
      });
    this.approvalSigningKey = options.signingKey ?? this.vault.getApprovalVerificationKey();
    this.nowMs = options.now ?? (() => Date.now());
    this.auditSink = options.auditSink;

    let fixture = options.fixture;
    if (fixture === undefined && options.fixturePath !== undefined) {
      fixture = loadConnectorFixture(options.fixturePath);
    }
    this.transport =
      options.transport ??
      (fixture !== undefined
        ? new ReplayMcpTransport(fixture)
        : new HttpMcpTransport());
    this.requireCredential =
      options.requireConnectorCredential ?? this.transport.kind === 'http';

    if (fixture !== undefined) {
      for (const server of fixture.servers) {
        this.registerFixtureServer(server);
      }
    }
  }

  public getVault(): QuantIdTokenVault {
    return this.vault;
  }

  public getTransportKind(): McpTransport['kind'] {
    return this.transport.kind;
  }

  public registerServer(registration: McpServerRegistration): void {
    if (!SERVER_ID_RE.test(registration.serverId)) {
      throw new McpError('CONFIG_ERROR', `Invalid serverId "${registration.serverId}"`);
    }
    if (this.servers.has(registration.serverId)) {
      throw new McpError('CONFIG_ERROR', `Connector "${registration.serverId}" already registered`);
    }
    if (registration.destinationAllowlist.length === 0) {
      throw new McpError(
        'CONFIG_ERROR',
        `Connector "${registration.serverId}" requires a non-empty destinationAllowlist`,
      );
    }

    // Fail closed if the registered base URL itself violates the guard.
    try {
      assertDestinationAllowed(registration, registration.baseUrl);
    } catch (err) {
      const reason = err instanceof McpError ? err.message : 'invalid base URL';
      throw new McpError(
        'CONFIG_ERROR',
        `Connector "${registration.serverId}" baseUrl rejected: ${reason}`,
      );
    }

    const seen = new Set<string>();
    const tools = registration.tools.map((tool) => {
      if (!TOOL_NAME_RE.test(tool.name)) {
        throw new McpError('CONFIG_ERROR', `Invalid tool name "${tool.name}"`);
      }
      if (seen.has(tool.name)) {
        throw new McpError(
          'CONFIG_ERROR',
          `Duplicate tool "${tool.name}" on connector "${registration.serverId}"`,
        );
      }
      seen.add(tool.name);
      if (tool.riskLevel !== 'read' && tool.riskLevel !== 'write' && tool.riskLevel !== 'destructive') {
        throw new McpError('CONFIG_ERROR', `Invalid riskLevel for tool "${tool.name}"`);
      }
      if (!Array.isArray(tool.requiredScopes) || tool.requiredScopes.some((s) => typeof s !== 'string')) {
        throw new McpError('CONFIG_ERROR', `Invalid requiredScopes for tool "${tool.name}"`);
      }
      return Object.freeze({ ...tool, requiredScopes: Object.freeze([...tool.requiredScopes]) });
    });

    this.servers.set(
      registration.serverId,
      Object.freeze({
        ...registration,
        destinationAllowlist: Object.freeze([...registration.destinationAllowlist]),
        tools: Object.freeze(tools),
      }),
    );
  }

  private registerFixtureServer(server: ConnectorFixtureServer): void {
    this.registerServer({
      serverId: server.serverId,
      baseUrl: server.baseUrl,
      destinationAllowlist: server.destinationAllowlist,
      ...(server.allowLoopbackFixture === true ? { allowLoopbackFixture: true } : {}),
      ...(server.loopbackFixture !== undefined
        ? { loopbackFixture: server.loopbackFixture }
        : {}),
      tools: server.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        riskLevel: tool.riskLevel,
        requiredScopes: tool.requiredScopes,
        inputSchema: tool.inputSchema,
        ...(tool.requiresApprovalCard === true ? { requiresApprovalCard: true } : {}),
        ...(tool.idempotent === true ? { idempotent: true } : {}),
      })),
    });
  }

  public listServers(): readonly PublicMcpServerDescriptor[] {
    return Array.from(this.servers.values())
      .sort((a, b) => a.serverId.localeCompare(b.serverId))
      .map((server) => ({
        serverId: server.serverId,
        baseUrl: server.baseUrl,
        tools: server.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          riskLevel: tool.riskLevel,
          requiredScopes: [...tool.requiredScopes],
          requiresApprovalCard:
            tool.requiresApprovalCard === true || tool.riskLevel === 'destructive',
          inputSchema: tool.inputSchema,
        })),
      }));
  }

  public getAuditEvents(): readonly McpAuditEvent[] {
    return [...this.auditEvents];
  }

  public async invoke(request: McpInvokeRequest): Promise<McpInvokeSuccess> {
    const outcome = await this.attempt(request);
    if (!outcome.ok) {
      throw new McpError(outcome.error.code, outcome.error.message);
    }
    return outcome;
  }

  public async invokeSafe(request: McpInvokeRequest): Promise<McpInvokeOutcome> {
    return this.attempt(request);
  }

  private async attempt(request: McpInvokeRequest): Promise<McpInvokeOutcome> {
    const ctx: AttemptContext = {
      startedMs: this.nowMs(),
      request,
      tenantId: typeof request.principal?.tenantId === 'string'
        ? request.principal.tenantId
        : 'unknown',
      sub: typeof request.principal?.sub === 'string' ? request.principal.sub : 'unknown',
    };

    try {
      if (typeof request.serverId !== 'string' || request.serverId.trim().length === 0) {
        throw new McpError('INVALID_REQUEST', 'serverId is required');
      }
      if (typeof request.toolName !== 'string' || request.toolName.trim().length === 0) {
        throw new McpError('INVALID_REQUEST', 'toolName is required');
      }

      const registration = this.servers.get(request.serverId);
      if (registration === undefined) {
        throw new McpError('UNKNOWN_SERVER', `Connector "${request.serverId}" is not registered`);
      }
      ctx.registration = registration;

      const tool = registration.tools.find((entry) => entry.name === request.toolName);
      if (tool === undefined) {
        throw new McpError(
          'UNKNOWN_TOOL',
          `Tool "${request.toolName}" is not registered on "${registration.serverId}"`,
        );
      }
      ctx.tool = tool;

      const principal = request.principal;
      if (!basicPrincipalUsable(principal)) {
        throw new McpError(
          'INVALID_PRINCIPAL',
          'Missing or invalid QuantID principal (sub, tenantId, scopes required)',
        );
      }
      ctx.tenantId = principal.tenantId;
      ctx.sub = principal.sub;

      // 3. Tenant isolation (cross-tenant needs explicit platform scope)
      const targetTenantId = request.targetTenantId ?? principal.tenantId;
      if (
        targetTenantId !== principal.tenantId &&
        !hasMatchingScope(principal.scopes, CROSS_TENANT_SCOPE)
      ) {
        throw new McpError(
          'TENANT_MISMATCH',
          'Principal tenant does not match the requested target tenant',
        );
      }

      // 4. Required scopes
      const missing = findMissingScopes(principal.scopes, tool.requiredScopes);
      if (missing.length > 0) {
        throw new McpError(
          'INSUFFICIENT_SCOPE',
          `Principal lacks required scope(s): ${missing.join(', ')}`,
          { missingScopes: missing },
        );
      }

      // 5. SSRF + destination guard BEFORE any exchange/transport work
      const targetUrl = request.targetUrl ?? registration.baseUrl;
      const guardedUrl = assertDestinationAllowed(registration, targetUrl);

      // 6. Digest-bound approval for write/destructive tools
      const args = request.arguments ?? {};
      const needsApproval = tool.riskLevel !== 'read' || tool.requiresApprovalCard === true;
      if (needsApproval) {
        this.assertApproval(tool, registration, targetTenantId, principal, args, request.approval);
      }

      // 7. Single-tool-scoped QuantID grant (single use)
      let grant: ToolGrant;
      if (request.grantToken !== undefined) {
        grant = this.vault.consume(request.grantToken, {
          serverId: registration.serverId,
          toolName: tool.name,
          tenantId: principal.tenantId,
          sub: principal.sub,
        });
      } else {
        grant = this.vault.exchange(principal, {
          toolName: tool.name,
          serverId: registration.serverId,
        });
      }

      // 8. Server-side connector credential (never exposed)
      let credential: ConnectorCredential | undefined;
      if (this.requireCredential) {
        credential = this.vault.getConnectorCredential(registration.serverId, targetTenantId);
      }

      // 9. Transport
      let response: McpTransportResponse;
      try {
        response = await this.transport.send({
          serverId: registration.serverId,
          baseUrl: registration.baseUrl,
          targetUrl: guardedUrl.toString(),
          toolName: tool.name,
          arguments: args,
          grant,
          ...(credential !== undefined ? { credential } : {}),
        });
      } catch (err) {
        if (err instanceof McpError) throw err;
        throw new McpError('TRANSPORT_ERROR', 'Connector transport failed');
      }

      const auditEvent = this.buildAudit(ctx, {
        decision: 'allow',
        targetUrl: guardedUrl.toString(),
      });
      this.emit(auditEvent);

      return {
        ok: true,
        serverId: registration.serverId,
        toolName: tool.name,
        riskLevel: tool.riskLevel,
        status: response.status,
        result: response.body,
        auditEvent,
      };
    } catch (err) {
      const mcp =
        err instanceof McpError
          ? err
          : new McpError('TRANSPORT_ERROR', 'Unexpected gateway failure');
      const auditEvent = this.buildAudit(ctx, {
        decision: 'deny',
        errorCode: mcp.code,
        targetUrl: request.targetUrl ?? ctx.registration?.baseUrl ?? '',
      });
      this.emit(auditEvent);
      return {
        ok: false,
        error: { code: mcp.code, message: mcp.message, statusCode: mcp.statusCode },
        auditEvent,
      };
    }
  }

  private assertApproval(
    tool: McpToolDefinition,
    registration: McpServerRegistration,
    targetTenantId: string,
    principal: QuantPrincipal,
    args: Readonly<Record<string, unknown>>,
    approval: ToolApprovalGrant | undefined,
  ): void {
    if (approval === undefined) {
      throw new McpError(
        'APPROVAL_REQUIRED',
        `Explicit approval is required before executing ${tool.riskLevel} tool "${tool.name}"`,
      );
    }
    if (
      typeof approval.approvalId !== 'string' ||
      approval.approvalId.trim().length === 0 ||
      approval.toolName !== tool.name ||
      approval.serverId !== registration.serverId ||
      approval.tenantId !== targetTenantId ||
      approval.sub !== principal.sub
    ) {
      throw new McpError(
        'APPROVAL_REQUIRED',
        'Approval does not match this tool, connector, tenant, and principal',
      );
    }

    const expectedDigest = computeApprovalDigest({
      serverId: registration.serverId,
      toolName: tool.name,
      tenantId: targetTenantId,
      sub: principal.sub,
      arguments: args,
    });
    if (approval.argumentsDigest !== expectedDigest) {
      throw new McpError(
        'APPROVAL_REQUIRED',
        'Approval digest does not match the invoked arguments',
      );
    }

    if (typeof approval.signature !== 'string' || approval.signature.length === 0) {
      throw new McpError('APPROVAL_REQUIRED', 'Approval HMAC signature is required');
    }
    const expectedSig = signToolApproval(approval, this.approvalSigningKey).signature;
    const providedBuf = Buffer.from(approval.signature, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      throw new McpError('APPROVAL_REQUIRED', 'Approval signature verification failed');
    }
    if (this.usedApprovalIds.has(approval.approvalId)) {
      throw new McpError('APPROVAL_REQUIRED', 'Approval has already been consumed');
    }

    const nowMs = this.nowMs();
    const expiresMs = Date.parse(approval.expiresAt);
    const approvedMs = Date.parse(approval.approvedAt);
    if (Number.isNaN(expiresMs) || Number.isNaN(approvedMs)) {
      throw new McpError('APPROVAL_REQUIRED', 'Approval contains invalid timestamps');
    }
    if (nowMs >= expiresMs) {
      throw new McpError('APPROVAL_REQUIRED', 'Approval has expired');
    }
    if (approvedMs > nowMs + 5_000) {
      throw new McpError('APPROVAL_REQUIRED', 'Approval timestamp is in the future');
    }
    this.usedApprovalIds.add(approval.approvalId);
  }

  private buildAudit(
    ctx: AttemptContext,
    outcome: {
      readonly decision: 'allow' | 'deny';
      readonly errorCode?: McpError['code'];
      readonly targetUrl: string;
    },
  ): McpAuditEvent {
    const risk: McpRiskLevel | 'unknown' = ctx.tool?.riskLevel ?? 'unknown';
    const event: McpAuditEvent = {
      eventId: randomUUID(),
      type: 'mcp.tool.invocation',
      serverId: ctx.request.serverId,
      toolName: ctx.request.toolName,
      riskLevel: risk,
      tenantId: ctx.tenantId,
      sub: ctx.sub,
      decision: outcome.decision,
      ...(outcome.errorCode !== undefined ? { errorCode: outcome.errorCode } : {}),
      targetHost: outcome.targetUrl.length > 0 ? describeTargetHost(outcome.targetUrl) : 'unknown',
      argumentsDigest: computeArgumentsDigest(ctx.request.arguments),
      durationMs: Math.max(0, this.nowMs() - ctx.startedMs),
      at: new Date(this.nowMs()).toISOString(),
    };
    return Object.freeze(event);
  }

  private emit(event: McpAuditEvent): void {
    // Defense in depth: audit events never carry credentials, but redact anyway.
    const safe = redactAuditRecord(event);
    this.auditEvents.push(safe);
    if (this.auditEvents.length > AUDIT_LOG_LIMIT) this.auditEvents.shift();
    if (this.auditSink !== undefined) this.auditSink(safe);
  }
}

export function createMcpGateway(options: McpToolGatewayOptions): McpToolGateway {
  return new McpToolGateway(options);
}
