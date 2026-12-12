// ============================================================================
// QuantOS v3.0 — QuantMCP Gateway HTTP Server (default 127.0.0.1:4007)
// ============================================================================
//
// Zero external runtime dependencies (`node:http` only).
//
// ROUTES
//   GET  /health      — liveness + connector/tool counts (no secrets)
//   GET  /mcp         — public connector + tool descriptors (no secrets)
//   POST /mcp/invoke  — authorize a QuantID bearer principal, then invoke
//
// SECURITY
//   - The calling principal is verified from `Authorization: Bearer <HS256>`
//     ONLY; a body-supplied principal is never trusted.
//   - Responses contain tool output + a redacted audit event. Connector
//     credentials, grant handles, and QuantID tokens never leave the process.
//   - Requests default to offline replay fixtures; `mode: 'http'` opts into the
//     live connector transport.

import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  McpError,
  toWireError,
  type ConnectorFixtureFile,
  type McpInvokeRequest,
  type ToolApprovalGrant,
} from './types.js';
import {
  HttpMcpTransport,
  McpToolGateway,
  ReplayMcpTransport,
  createMcpGateway,
  loadConnectorFixture,
} from './gateway.js';
import { QuantIdTokenVault } from './token-vault.js';

export interface QuantMcpServerOptions {
  readonly gateway?: McpToolGateway;
  readonly vault?: QuantIdTokenVault;
  readonly signingKey?: string | Buffer;
  readonly fixture?: ConnectorFixtureFile;
  readonly fixturePath?: string;
  /** `replay` (default) uses offline fixtures; `http` contacts live connectors */
  readonly mode?: 'replay' | 'http';
  readonly host?: string;
  readonly port?: number;
  readonly now?: () => number;
}

export interface QuantMcpServerInstance {
  readonly server: Server;
  readonly gateway: McpToolGateway;
  readonly vault: QuantIdTokenVault;
  listen(
    port?: number,
    host?: string,
  ): Promise<{ port: number; host: string; url: string }>;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_PORT = 4007;

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    bytes += buf.length;
    if (bytes > MAX_BODY_BYTES) {
      throw new McpError('INVALID_REQUEST', 'Request payload exceeds 1 MiB limit');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw.length === 0) {
    throw new McpError('INVALID_REQUEST', 'Request body must be a JSON object');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new McpError('INVALID_REQUEST', 'Request body must be valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new McpError('INVALID_REQUEST', 'Request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function readBearer(req: IncomingMessage): string {
  const header = req.headers['authorization'];
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string') {
    throw new McpError('INVALID_PRINCIPAL', 'Missing Authorization bearer principal');
  }
  const match = /^Bearer\s+(\S+)$/i.exec(value.trim());
  if (match === null || match[1] === undefined) {
    throw new McpError('INVALID_PRINCIPAL', 'Authorization must be a Bearer token');
  }
  return match[1];
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function asApproval(value: unknown): ToolApprovalGrant | undefined {
  const record = optionalRecord(value);
  if (record === undefined) return undefined;
  const approval: ToolApprovalGrant = {
    approvalId: String(record['approvalId'] ?? ''),
    toolName: String(record['toolName'] ?? ''),
    serverId: String(record['serverId'] ?? ''),
    sub: String(record['sub'] ?? ''),
    tenantId: String(record['tenantId'] ?? ''),
    argumentsDigest: String(record['argumentsDigest'] ?? ''),
    approvedBy: String(record['approvedBy'] ?? ''),
    approvedAt: String(record['approvedAt'] ?? ''),
    expiresAt: String(record['expiresAt'] ?? ''),
    signature: String(record['signature'] ?? ''),
  };
  return approval;
}

function resolveSigningKey(options: QuantMcpServerOptions): string | Buffer {
  const key = options.signingKey ?? process.env.QUANT_MCP_SIGNING_KEY;
  if (key === undefined) {
    throw new McpError(
      'CONFIG_ERROR',
      'QUANT_MCP_SIGNING_KEY (or options.signingKey) is required to verify QuantID principals',
    );
  }
  return key;
}

export function createQuantMcpServer(
  options: QuantMcpServerOptions = {},
): QuantMcpServerInstance {
  const now = options.now ?? (() => Date.now());
  const mode = options.mode ?? 'replay';

  const vault =
    options.vault ??
    options.gateway?.getVault() ??
    new QuantIdTokenVault({ signingKey: resolveSigningKey(options), now });

  let gateway = options.gateway;
  if (gateway === undefined) {
    let fixture: ConnectorFixtureFile | undefined = options.fixture;
    if (fixture === undefined && options.fixturePath !== undefined) {
      fixture = loadConnectorFixture(options.fixturePath);
    }
    if (mode === 'replay' && fixture === undefined) {
      fixture = loadConnectorFixture();
    }
    const transport =
      mode === 'http'
        ? new HttpMcpTransport()
        : new ReplayMcpTransport(
            fixture ??
              (() => {
                throw new McpError('CONFIG_ERROR', 'Replay mode requires a connector fixture');
              })(),
          );
    gateway = createMcpGateway({
      vault,
      now,
      transport,
      ...(fixture !== undefined ? { fixture } : {}),
    });
  }
  const activeGateway = gateway;
  const activeVault = activeGateway.getVault();

  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname;

      if (method === 'GET' && (pathname === '/' || pathname === '/health')) {
        const servers = activeGateway.listServers();
        sendJson(res, 200, {
          status: 'ok',
          service: 'quant-mcp',
          version: '3.0.0',
          transport: activeGateway.getTransportKind(),
          servers: servers.length,
          tools: servers.reduce((total, entry) => total + entry.tools.length, 0),
          activeGrants: activeVault.activeGrantCount(),
          timestamp: new Date(now()).toISOString(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/mcp') {
        sendJson(res, 200, {
          service: 'quant-mcp',
          protocolVersion: '2025-03-26',
          servers: activeGateway.listServers(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/mcp/invoke') {
        const principal = activeVault.verify(readBearer(req));
        const body = await readJsonBody(req);

        const invokeRequest: McpInvokeRequest = {
          serverId: String(body['serverId'] ?? ''),
          toolName: String(body['toolName'] ?? ''),
          principal,
          ...(optionalString(body['grantToken']) !== undefined
            ? { grantToken: optionalString(body['grantToken']) }
            : {}),
          ...(optionalRecord(body['arguments']) !== undefined
            ? { arguments: optionalRecord(body['arguments']) }
            : {}),
          ...(optionalString(body['targetTenantId']) !== undefined
            ? { targetTenantId: optionalString(body['targetTenantId']) }
            : {}),
          ...(optionalString(body['targetUrl']) !== undefined
            ? { targetUrl: optionalString(body['targetUrl']) }
            : {}),
          ...(asApproval(body['approval']) !== undefined
            ? { approval: asApproval(body['approval']) }
            : {}),
        };

        const outcome = await activeGateway.invokeSafe(invokeRequest);
        if (!outcome.ok) {
          sendJson(res, outcome.error.statusCode, {
            error: { code: outcome.error.code, message: outcome.error.message },
            audit: outcome.auditEvent,
          });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          serverId: outcome.serverId,
          toolName: outcome.toolName,
          riskLevel: outcome.riskLevel,
          status: outcome.status,
          result: outcome.result,
          audit: outcome.auditEvent,
        });
        return;
      }

      sendJson(res, 404, {
        error: { code: 'NOT_FOUND', message: `Route not found: ${method} ${pathname}` },
      });
    } catch (err) {
      const wire = toWireError(err);
      sendJson(res, wire.statusCode, wire.body);
    }
  });

  return {
    server,
    gateway: activeGateway,
    vault: activeVault,
    listen(port = options.port ?? (Number(process.env.QUANT_MCP_PORT ?? DEFAULT_PORT) || DEFAULT_PORT), host = options.host ?? '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address() as AddressInfo;
          const resolvedHost = addr.address === '::' ? '127.0.0.1' : addr.address;
          resolve({
            port: addr.port,
            host: resolvedHost,
            url: `http://${resolvedHost}:${addr.port}`,
          });
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
  };
}

const isDirectMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectMain) {
  const app = createQuantMcpServer({
    mode: process.env.QUANT_MCP_TRANSPORT === 'http' ? 'http' : 'replay',
  });
  app
    .listen()
    .then(({ url }) => {
      console.log(`[quant-mcp] listening on ${url}`);
    })
    .catch((err: unknown) => {
      console.error('[quant-mcp] failed to start:', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}
