// ============================================================================
// QuantRouter — OpenAI-Compatible Universal AI Proxy Server (Default Port 4003)
// ============================================================================
//
// Zero external runtime dependencies — uses built-in node:http & node:crypto.
// Exports `createQuantRouterServer` with pluggable upstream `transport` and
// `usageGate` for live production HTTP and deterministic testing.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRouterError, QuantRouterError } from './errors.js';
import {
  QuantRouterEngine,
  SUPPORTED_PROVIDERS,
  type AIProvider,
  type ChatMessage,
  type QuantRouterEngineOptions,
} from './pool-router.js';
import type { CredentialAuthType } from './vault.js';

export interface McpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly category: 'read' | 'write' | 'destructive';
  readonly approvalRequired: boolean;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export const QUANT_ROUTER_MCP_TOOLS: readonly McpToolDescriptor[] = Object.freeze([
  {
    name: 'quant_router_list_models',
    description: 'List all available AI model aliases and provider routing candidates.',
    category: 'read',
    approvalRequired: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'quant_router_pool_status',
    description:
      'Inspect redacted BYO account health, cooldown timers, RPM/daily quota usage, and request counts (zero secrets).',
    category: 'read',
    approvalRequired: false,
    inputSchema: {
      type: 'object',
      properties: {
        ownerId: { type: 'string', description: 'Optional Quant user ID filter.' },
      },
    },
  },
  {
    name: 'quant_router_chat_completion',
    description:
      'Execute an OpenAI-compatible chat completion routed across BYO subscription pool with automatic failover and Quant Credits fallback.',
    category: 'write',
    approvalRequired: false,
    inputSchema: {
      type: 'object',
      required: ['model', 'messages'],
      properties: {
        model: { type: 'string' },
        messages: {
          type: 'array',
          items: {
            type: 'object',
            required: ['role', 'content'],
            properties: {
              role: { type: 'string', enum: ['system', 'user', 'assistant', 'tool'] },
              content: { type: 'string' },
            },
          },
        },
        temperature: { type: 'number' },
        max_tokens: { type: 'integer', minimum: 1 },
      },
    },
  },
  {
    name: 'quant_router_register_byo_account',
    description:
      'Register an AES-256-GCM encrypted BYO subscription API key or OAuth token into the user routing pool.',
    category: 'write',
    approvalRequired: true,
    inputSchema: {
      type: 'object',
      required: ['ownerId', 'provider', 'secret'],
      properties: {
        accountId: { type: 'string' },
        ownerId: { type: 'string' },
        provider: { type: 'string', enum: [...SUPPORTED_PROVIDERS] },
        secret: { type: 'string', description: 'Encrypted immediately at rest; never logged or returned.' },
        priority: { type: 'integer', minimum: 0 },
        rpmLimit: { type: 'integer', minimum: 1 },
        dailyLimit: { type: 'integer', minimum: 1 },
      },
    },
  },
  {
    name: 'quant_router_remove_byo_account',
    description: 'Delete a BYO subscription account and purge its encrypted credential from the vault.',
    category: 'destructive',
    approvalRequired: true,
    inputSchema: {
      type: 'object',
      required: ['accountId'],
      properties: {
        accountId: { type: 'string' },
      },
    },
  },
]);

export interface QuantRouterServerOptions extends QuantRouterEngineOptions {
  readonly engine?: QuantRouterEngine;
}

export interface QuantRouterServerInstance {
  readonly server: Server;
  readonly engine: QuantRouterEngine;
  listen(port?: number, host?: string): Promise<{ port: number; host: string; url: string }>;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB for chat payloads

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

/**
 * MCP Streamable HTTP (2025-03-26) compliant chunked JSON response helper.
 * Uses explicit RFC 9112 chunked framing so streaming MCP intermediaries and
 * strict HTTP/1.1 clients parse `/mcp` cleanly.
 */
function sendChunkedJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'transfer-encoding': 'chunked',
    'cache-control': 'no-store',
  });
  res.write(payload);
  res.end();
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw createRouterError('Request payload exceeds 2 MiB limit', 413, 'INVALID_REQUEST');
    }
    chunks.push(buf);
  }

  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw.length === 0) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw createRouterError('Request body must be valid JSON', 400, 'INVALID_REQUEST');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw createRouterError('Request body must be a JSON object', 400, 'INVALID_REQUEST');
  }

  return parsed as Record<string, unknown>;
}

export function createQuantRouterServer(
  options: QuantRouterServerOptions = {},
): QuantRouterServerInstance {
  const now = options.now ?? (() => new Date());
  const engine = options.engine ?? new QuantRouterEngine(options);

  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
      const pathname = parsedUrl.pathname;

      // GET / — Headless QuantRouter Spine Service Metadata (ADR-031: zero UI apps in quant-platform)
      if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '')) {
        const body = JSON.stringify({
          service: 'quant-router',
          version: '3.0.0',
          status: 'ok',
          health: '/health',
          mcp: '/mcp',
        });
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': Buffer.byteLength(body),
          'cache-control': 'no-store',
        });
        if (method === 'HEAD') res.end();
        else res.end(body);
        return;
      }

      // GET /health
      if (method === 'GET' && pathname === '/health') {
        const status = engine.getPoolStatus();
        sendJson(res, 200, {
          status: 'ok',
          service: 'quant-router',
          version: '3.0.0',
          poolSummary: status.summary,
          vaultKeyFingerprint: engine.vault.getKeyFingerprint(),
          timestamp: now().toISOString(),
        });
        return;
      }

      // GET /mcp
      if (method === 'GET' && pathname === '/mcp') {
        sendChunkedJson(res, 200, {
          service: 'quant-router',
          protocolVersion: '2025-03-26',
          tools: QUANT_ROUTER_MCP_TOOLS,
        });
        return;
      }

      // GET /v1/models (OpenAI-compatible)
      if (method === 'GET' && pathname === '/v1/models') {
        const created = Math.floor(now().getTime() / 1000);
        sendJson(res, 200, {
          object: 'list',
          data: engine.listModels().map((m) => ({
            id: m.id,
            object: 'model',
            created,
            owned_by: m.ownedBy,
            description: m.description,
            providers: [...new Set(m.candidates.map((c) => c.provider))],
            quant_fallback_model: m.quantFallbackModel,
          })),
        });
        return;
      }

      // POST /v1/pool/accounts (registers encrypted BYO subscription account; NEVER returns secret)
      if (method === 'POST' && pathname === '/v1/pool/accounts') {
        const body = await readJsonBody(req);
        const account = engine.registerAccount({
          accountId: body.accountId as string | undefined,
          ownerId: body.ownerId as string,
          provider: body.provider as AIProvider,
          secret: body.secret as string,
          authType: body.authType as CredentialAuthType | undefined,
          label: body.label as string | undefined,
          priority: body.priority as number | undefined,
          rpmLimit: body.rpmLimit as number | undefined,
          dailyLimit: body.dailyLimit as number | undefined,
          baseUrl: body.baseUrl as string | undefined,
          models: body.models as string[] | undefined,
          enabled: body.enabled as boolean | undefined,
        });
        sendJson(res, 201, { account });
        return;
      }

      // GET /v1/pool/status (redacted account health, cooldowns, request counts — ZERO leaked secrets!)
      if (method === 'GET' && pathname === '/v1/pool/status') {
        const ownerId = parsedUrl.searchParams.get('ownerId') ?? undefined;
        const snapshot = engine.getPoolStatus(ownerId);
        sendJson(res, 200, snapshot);
        return;
      }

      // POST /v1/chat/completions (OpenAI-compatible proxy with Quant routing headers)
      if (method === 'POST' && pathname === '/v1/chat/completions') {
        const body = await readJsonBody(req);
        const headerOwner = req.headers['x-quant-owner-id'];
        const ownerId =
          (typeof headerOwner === 'string' && headerOwner.trim().length > 0
            ? headerOwner.trim()
            : undefined) ??
          (typeof body.user === 'string' && body.user.trim().length > 0
            ? body.user.trim()
            : undefined) ??
          (typeof body.ownerId === 'string' && body.ownerId.trim().length > 0
            ? body.ownerId.trim()
            : undefined) ??
          'default';

        const result = await engine.chatCompletion({
          ownerId,
          model: body.model as string,
          messages: body.messages as ChatMessage[],
          temperature: body.temperature as number | undefined,
          maxTokens: (body.max_tokens ?? body.maxTokens) as number | undefined,
          requestId: (req.headers['x-request-id'] as string | undefined) ?? undefined,
          allowQuantFallback:
            typeof body.allow_quant_fallback === 'boolean'
              ? body.allow_quant_fallback
              : undefined,
        });

        sendJson(res, 200, result.completion, {
          'x-quant-provider': result.routing.provider,
          'x-quant-account-id': result.routing.accountId,
          'x-quant-billing-mode': result.routing.billingMode,
          'x-quant-failover-attempts': String(result.routing.failoverAttempts),
          ...(result.routing.reservationId
            ? { 'x-quant-reservation-id': result.routing.reservationId }
            : {}),
        });
        return;
      }

      sendJson(res, 404, {
        error: { code: 'NOT_FOUND', message: `Route not found: ${method} ${pathname}` },
      });
    } catch (err) {
      if (err instanceof QuantRouterError) {
        sendJson(res, err.statusCode, {
          error: {
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {}),
          },
        });
        return;
      }
      sendJson(res, 500, {
        error: {
          code: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : 'Unexpected proxy error',
        },
      });
    }
  });

  return {
    server,
    engine,
    listen(port = Number(process.env.PORT ?? 4003), host = '127.0.0.1') {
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
          engine.close();
          resolve();
          return;
        }
        server.close((err) => {
          engine.close();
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
  const app = createQuantRouterServer();
  app
    .listen()
    .then(({ url }) => {
      console.log(`[quant-router] listening on ${url}`);
    })
    .catch((err) => {
      console.error('[quant-router] failed to start:', err);
      process.exitCode = 1;
    });
}
