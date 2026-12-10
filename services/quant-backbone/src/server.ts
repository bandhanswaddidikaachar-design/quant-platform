import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { QuantMemoryEngine, type InterestSignalInput, type SemanticChunkInput } from './quant-memory.js';
import { QuantSearchEngine, type SearchDocument } from './quant-search.js';
import { QuantShieldEngine, type MediaSafetyCheckInput, type WafInspectInput } from './quant-shield.js';

export const QUANT_BACKBONE_MCP_TOOLS = Object.freeze([
  {
    name: 'backbone_search_all',
    description: 'Search tenant-isolated documents across all connected QuantOS apps.',
    category: 'read',
    approvalRequired: false,
    inputSchema: { type: 'object', required: ['ownerId', 'q'], properties: { ownerId: { type: 'string' }, q: { type: 'string' } } },
  },
  {
    name: 'backbone_recall_signals',
    description: 'Fetch cross-app user_interest_signals affinity profile.',
    category: 'read',
    approvalRequired: false,
    inputSchema: { type: 'object', required: ['userId'], properties: { userId: { type: 'string' } } },
  },
  {
    name: 'backbone_shield_inspect',
    description: 'Inspect an inbound HTTP payload or media hash through Coraza/QuantShield.',
    category: 'read',
    approvalRequired: false,
    inputSchema: { type: 'object', required: ['method', 'path'], properties: { method: { type: 'string' }, path: { type: 'string' }, body: { type: 'string' } } },
  },
]);

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.write(JSON.stringify(payload));
  res.end();
}

async function readJson<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return (raw ? JSON.parse(raw) : {}) as T;
}

export interface QuantBackboneServer {
  readonly server: Server;
  readonly memory: QuantMemoryEngine;
  readonly search: QuantSearchEngine;
  readonly shield: QuantShieldEngine;
  listen(port?: number, host?: string): Promise<{ port: number; host: string; url: string }>;
  close(): Promise<void>;
}

export function createQuantBackboneServer(): QuantBackboneServer {
  const memory = new QuantMemoryEngine();
  const search = new QuantSearchEngine();
  const shield = new QuantShieldEngine();

  const server = createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    try {
      // GET / — Headless QuantBackbone Spine Service Metadata (ADR-031: zero UI apps in quant-platform)
      if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '')) {
        const body = JSON.stringify({
          service: 'quant-backbone',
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

      if (method === 'GET' && pathname === '/health') {
        sendJson(res, 200, { status: 'ok', service: 'quant-backbone', components: ['memory', 'search', 'shield'] });
        return;
      }

      if (method === 'GET' && pathname === '/mcp') {
        sendJson(res, 200, { service: 'quant-backbone', tools: QUANT_BACKBONE_MCP_TOOLS });
        return;
      }

      if (method === 'POST' && pathname === '/v1/memory/signals') {
        const body = await readJson<InterestSignalInput>(req);
        const result = memory.projectSignal(body);
        sendJson(res, result.inserted ? 201 : 200, result);
        return;
      }

      const sigMatch = /^\/v1\/memory\/signals\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && sigMatch?.[1]) {
        sendJson(res, 200, memory.getUserSignalProfile(decodeURIComponent(sigMatch[1])));
        return;
      }

      if (method === 'POST' && pathname === '/v1/memory/chunks') {
        const body = await readJson<SemanticChunkInput>(req);
        const chunk = memory.indexChunk(body);
        const { tokens: _omit, ...pub } = chunk;
        sendJson(res, 201, { chunk: pub });
        return;
      }

      if (method === 'GET' && pathname === '/v1/memory/recall') {
        const ownerId = url.searchParams.get('ownerId') ?? '';
        const q = url.searchParams.get('q') ?? '';
        sendJson(res, 200, { results: memory.recall(ownerId, q) });
        return;
      }

      if (method === 'POST' && pathname === '/v1/search/documents') {
        const body = await readJson<SearchDocument>(req);
        sendJson(res, 201, { document: search.upsert(body) });
        return;
      }

      if (method === 'GET' && pathname === '/v1/search') {
        const ownerId = url.searchParams.get('ownerId') ?? '';
        const q = url.searchParams.get('q') ?? '';
        const app = url.searchParams.get('app') ?? undefined;
        sendJson(res, 200, { hits: search.query({ ownerId, q, app }) });
        return;
      }

      if (method === 'POST' && pathname === '/v1/shield/inspect') {
        const body = await readJson<WafInspectInput>(req);
        const verdict = shield.inspectRequest(body);
        sendJson(res, verdict.allowed ? 200 : 403, verdict);
        return;
      }

      if (method === 'POST' && pathname === '/v1/shield/media-check') {
        const body = await readJson<MediaSafetyCheckInput>(req);
        const verdict = shield.checkMediaSafety(body);
        sendJson(res, verdict.allowed ? 200 : 403, verdict);
        return;
      }

      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: `Unknown route: ${method} ${pathname}` } });
    } catch (err) {
      sendJson(res, 400, { error: { code: 'BAD_REQUEST', message: err instanceof Error ? err.message : String(err) } });
    }
  });

  return {
    server,
    memory,
    search,
    shield,
    listen(port = Number(process.env.PORT ?? 4004), host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address() as AddressInfo;
          resolve({ port: addr.port, host: addr.address, url: `http://${addr.address}:${addr.port}` });
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    },
  };
}
