// ============================================================================
// QuantPay — Production Node 24 HTTP Server (Default Port 4002)
// ============================================================================
//
// Zero external runtime dependencies — uses built-in node:http & node:url.
// Exports `createQuantPayServer` so tests can bind ephemeral port 0.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPayError, QuantPayError } from './errors.js';
import {
  HyperswitchAdapter,
  OpenMeterEmitter,
  type HyperswitchAdapterOptions,
  type OpenMeterEmitterOptions,
  type PaymentOrchestratorPort,
} from './hyperswitch-port.js';
import { QuantLedger, type CreditBucket } from './ledger.js';
import {
  MarketplaceLedger,
  PayoutService,
  type MarketplaceChannel,
  type MarketplaceLedgerOptions,
  type PayoutRailPort,
  type PayoutServiceOptions,
} from './marketplace.js';
import { UsageGate, type UsageGateOptions } from './usage-gate.js';

export interface McpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly category: 'read' | 'write' | 'destructive';
  readonly approvalRequired: boolean;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export const QUANT_PAY_MCP_TOOLS: readonly McpToolDescriptor[] = Object.freeze([
  {
    name: 'quant_pay_get_wallet',
    description:
      'Inspect derived wallet balances (daily, monthly, purchased, held, creator earnings) and overage policy.',
    category: 'read',
    approvalRequired: false,
    inputSchema: {
      type: 'object',
      required: ['ownerId'],
      properties: {
        ownerId: { type: 'string', description: 'Quant user or organization ID.' },
      },
    },
  },
  {
    name: 'quant_pay_topup_wallet',
    description: 'Credit a user wallet from an external settlement rail (idempotent).',
    category: 'write',
    approvalRequired: true,
    inputSchema: {
      type: 'object',
      required: ['ownerId', 'amount', 'idempotencyKey'],
      properties: {
        ownerId: { type: 'string' },
        amount: { type: 'integer', minimum: 1 },
        idempotencyKey: { type: 'string' },
        bucket: { type: 'string', enum: ['DAILY', 'MONTHLY', 'PURCHASED'] },
        reason: { type: 'string' },
      },
    },
  },
  {
    name: 'quant_pay_reserve_usage',
    description:
      'Fail-closed usage gate reservation: moves estimated credits into RESERVATION_HOLD.',
    category: 'write',
    approvalRequired: false,
    inputSchema: {
      type: 'object',
      required: ['ownerId', 'actionKey', 'kind'],
      properties: {
        ownerId: { type: 'string' },
        actionKey: { type: 'string' },
        kind: { type: 'string' },
        quantity: { type: 'number', exclusiveMinimum: 0 },
        estimatedCredits: { type: 'integer', minimum: 0 },
        ttlMs: { type: 'integer', minimum: 1 },
      },
    },
  },
  {
    name: 'quant_pay_settle_usage',
    description:
      'Settle an open usage reservation against measured actual cost and automatically refund any remainder.',
    category: 'write',
    approvalRequired: false,
    inputSchema: {
      type: 'object',
      required: ['actualCost'],
      properties: {
        reservationId: { type: 'string' },
        ownerId: { type: 'string' },
        actionKey: { type: 'string' },
        actualCost: { type: 'integer', minimum: 0 },
      },
    },
  },
  {
    name: 'quant_pay_release_usage',
    description: 'Release an open reservation and refund 100% of held credits back to the wallet.',
    category: 'write',
    approvalRequired: false,
    inputSchema: {
      type: 'object',
      properties: {
        reservationId: { type: 'string' },
        ownerId: { type: 'string' },
        actionKey: { type: 'string' },
        reason: { type: 'string' },
      },
    },
  },
  {
    name: 'quant_pay_marketplace_purchase',
    description:
      'Execute an atomic marketplace purchase with configurable creator/platform split (default 85/15 QuantStore, 70/30 QuantAds).',
    category: 'write',
    approvalRequired: true,
    inputSchema: {
      type: 'object',
      required: ['purchaseId', 'buyerId', 'sellerId', 'listingId', 'priceCredits'],
      properties: {
        purchaseId: { type: 'string' },
        buyerId: { type: 'string' },
        sellerId: { type: 'string' },
        listingId: { type: 'string' },
        priceCredits: { type: 'integer', minimum: 1 },
        channel: { type: 'string', enum: ['quantstore', 'quantads', 'custom'] },
        commissionRate: { type: 'number', minimum: 0, exclusiveMaximum: 1 },
      },
    },
  },
  {
    name: 'quant_pay_create_checkout',
    description:
      'Create a hosted payment checkout session via Juspay Hyperswitch (fails closed if unconfigured).',
    category: 'destructive',
    approvalRequired: true,
    inputSchema: {
      type: 'object',
      required: ['ownerId', 'amountMinor', 'currency', 'credits'],
      properties: {
        ownerId: { type: 'string' },
        amountMinor: { type: 'integer', minimum: 1 },
        currency: { type: 'string', minLength: 3, maxLength: 3 },
        credits: { type: 'integer', minimum: 1 },
        returnUrl: { type: 'string' },
      },
    },
  },
]);

const UNCONFIGURED_PAYOUT_RAIL: PayoutRailPort = {
  id: 'unconfigured',
  isConfigured: () => false,
  async dispatch() {
    throw createPayError('Payout rail is not configured', 503, 'PROVIDER_NOT_CONFIGURED');
  },
};

export interface QuantPayServerOptions {
  readonly sqlitePath?: string;
  readonly ledger?: QuantLedger;
  readonly usageGate?: UsageGate;
  readonly usageGateOptions?: UsageGateOptions;
  readonly marketplace?: MarketplaceLedger;
  readonly marketplaceOptions?: MarketplaceLedgerOptions;
  readonly payouts?: PayoutService;
  readonly payoutRail?: PayoutRailPort;
  readonly payoutOptions?: PayoutServiceOptions;
  readonly hyperswitch?: PaymentOrchestratorPort;
  readonly hyperswitchOptions?: HyperswitchAdapterOptions;
  readonly openMeter?: OpenMeterEmitter;
  readonly openMeterOptions?: OpenMeterEmitterOptions;
  readonly now?: () => Date;
}

export interface QuantPayServerInstance {
  readonly server: Server;
  readonly ledger: QuantLedger;
  readonly usageGate: UsageGate;
  readonly marketplace: MarketplaceLedger;
  readonly payouts: PayoutService;
  readonly hyperswitch: PaymentOrchestratorPort;
  readonly openMeter: OpenMeterEmitter;
  listen(port?: number, host?: string): Promise<{ port: number; host: string; url: string }>;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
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
      throw createPayError('Request payload exceeds 1 MiB limit', 413, 'INVALID_REQUEST');
    }
    chunks.push(buf);
  }

  if (chunks.length === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw.length === 0) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw createPayError('Request body must be valid JSON', 400, 'INVALID_REQUEST');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw createPayError('Request body must be a JSON object', 400, 'INVALID_REQUEST');
  }

  return parsed as Record<string, unknown>;
}

export function createQuantPayServer(options: QuantPayServerOptions = {}): QuantPayServerInstance {
  const now = options.now ?? (() => new Date());
  const ownsLedger = options.ledger === undefined;
  const ledger = options.ledger ?? new QuantLedger({ now, sqlitePath: options.sqlitePath });
  const openMeter = options.openMeter ?? new OpenMeterEmitter({ ...options.openMeterOptions, now });

  const ownsUsageGate = options.usageGate === undefined;
  const usageGate =
    options.usageGate ??
    new UsageGate(ledger, {
      ...options.usageGateOptions,
      now,
      onSettled: (event) => {
        openMeter.emit({
          type: 'quant.pay.usage.settled',
          subject: event.ownerId,
          time: event.settledAt,
          data: {
            reservationId: event.reservationId,
            actionKey: event.actionKey,
            kind: event.kind,
            actualCost: event.actualCost,
            estimatedCost: event.estimatedCost,
          },
        });
        options.usageGateOptions?.onSettled?.(event);
      },
    });

  const marketplace =
    options.marketplace ?? new MarketplaceLedger(ledger, options.marketplaceOptions);

  const payouts =
    options.payouts ??
    new PayoutService(ledger, options.payoutRail ?? UNCONFIGURED_PAYOUT_RAIL, {
      ...options.payoutOptions,
      now,
    });

  const hyperswitch = options.hyperswitch ?? new HyperswitchAdapter(options.hyperswitchOptions);

  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
      const pathname = parsedUrl.pathname;

      // GET / — Headless QuantPay Spine Service Metadata (ADR-031: zero UI apps in quant-platform)
      if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '')) {
        const body = JSON.stringify({
          service: 'quant-pay',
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
        const invariants = ledger.verifyInvariants();
        sendJson(res, 200, {
          status: invariants.valid ? 'ok' : 'degraded',
          service: 'quant-pay',
          version: '3.0.0',
          ledgerEntries: invariants.entryCount,
          ledgerTransactions: invariants.transactionCount,
          invariantsValid: invariants.valid,
          hyperswitchConfigured: hyperswitch.isConfigured(),
          openMeterPending: openMeter.pendingCount(),
          timestamp: now().toISOString(),
        });
        return;
      }

      // GET /mcp
      if (method === 'GET' && pathname === '/mcp') {
        sendChunkedJson(res, 200, {
          service: 'quant-pay',
          protocolVersion: '2025-03-26',
          tools: QUANT_PAY_MCP_TOOLS,
        });
        return;
      }

      // GET /v1/wallets/:ownerId
      const walletMatch = pathname.match(/^\/v1\/wallets\/([^/]+)$/);
      if (method === 'GET' && walletMatch && walletMatch[1]) {
        const ownerId = decodeURIComponent(walletMatch[1]);
        const breakdown = ledger.getWalletBreakdown(ownerId);
        const overagePolicy = usageGate.getOveragePolicy(ownerId);
        sendJson(res, 200, {
          ownerId,
          balance: {
            daily: breakdown.daily,
            monthly: breakdown.monthly,
            purchased: breakdown.purchased,
            total: breakdown.total,
          },
          held: breakdown.held,
          earned: breakdown.earned,
          overagePolicy,
        });
        return;
      }

      // POST /v1/wallets/topup
      if (method === 'POST' && pathname === '/v1/wallets/topup') {
        const body = await readJsonBody(req);
        const ownerId = body.ownerId as string;
        const amount = body.amount as number;
        const idempotencyKey = body.idempotencyKey as string;
        const bucket = (body.bucket as CreditBucket | undefined) ?? 'PURCHASED';
        const kind = (body.kind as string | undefined) ?? 'topup';
        const reason = (body.reason as string | undefined) ?? 'Wallet top-up';

        if (kind === 'daily_grant') {
          const daily = usageGate.grantDailyAllowance(
            ownerId,
            body.utcDay as string | undefined,
            amount,
          );
          const breakdown = ledger.getWalletBreakdown(ownerId);
          sendJson(res, 200, {
            dailyGrant: daily,
            replayed: daily.replayed,
            balance: {
              daily: breakdown.daily,
              monthly: breakdown.monthly,
              purchased: breakdown.purchased,
              total: breakdown.total,
            },
          });
          return;
        }

        const tx = ledger.transfer({
          idempotencyKey,
          from: { type: 'EXTERNAL_RAIL', ownerId: 'topup', bucket },
          to: { type: 'USER_WALLET', ownerId, bucket },
          amount,
          kind,
          reason,
        });
        const breakdown = ledger.getWalletBreakdown(ownerId);
        sendJson(res, 200, {
          transaction: tx,
          replayed: tx.replayed,
          balance: {
            daily: breakdown.daily,
            monthly: breakdown.monthly,
            purchased: breakdown.purchased,
            total: breakdown.total,
          },
        });
        return;
      }

      // POST /v1/usage/reserve
      if (method === 'POST' && pathname === '/v1/usage/reserve') {
        const body = await readJsonBody(req);
        const result = usageGate.reserve({
          ownerId: body.ownerId as string,
          actionKey: body.actionKey as string,
          kind: body.kind as string,
          quantity: body.quantity as number | undefined,
          estimatedCredits: body.estimatedCredits as number | undefined,
          ttlMs: body.ttlMs as number | undefined,
          metadata: body.metadata as Record<string, unknown> | undefined,
        });
        sendJson(res, 200, result);
        return;
      }

      // POST /v1/usage/settle
      if (method === 'POST' && pathname === '/v1/usage/settle') {
        const body = await readJsonBody(req);
        const ref =
          typeof body.reservationId === 'string' && body.reservationId.length > 0
            ? { reservationId: body.reservationId }
            : { ownerId: body.ownerId as string, actionKey: body.actionKey as string };
        const result = usageGate.settle(ref, body.actualCost as number);
        const breakdown = ledger.getWalletBreakdown(result.reservation.ownerId);
        sendJson(res, 200, {
          ...result,
          balance: {
            daily: breakdown.daily,
            monthly: breakdown.monthly,
            purchased: breakdown.purchased,
            total: breakdown.total,
          },
          held: breakdown.held,
        });
        return;
      }

      // POST /v1/usage/release
      if (method === 'POST' && pathname === '/v1/usage/release') {
        const body = await readJsonBody(req);
        const ref =
          typeof body.reservationId === 'string' && body.reservationId.length > 0
            ? { reservationId: body.reservationId }
            : { ownerId: body.ownerId as string, actionKey: body.actionKey as string };
        const result = usageGate.release(ref, body.reason as string | undefined);
        const breakdown = ledger.getWalletBreakdown(result.reservation.ownerId);
        sendJson(res, 200, {
          ...result,
          balance: {
            daily: breakdown.daily,
            monthly: breakdown.monthly,
            purchased: breakdown.purchased,
            total: breakdown.total,
          },
          held: breakdown.held,
        });
        return;
      }

      // POST /v1/marketplace/purchase
      if (method === 'POST' && pathname === '/v1/marketplace/purchase') {
        const body = await readJsonBody(req);
        const purchase = marketplace.purchase({
          purchaseId: body.purchaseId as string,
          buyerId: body.buyerId as string,
          sellerId: body.sellerId as string,
          listingId: body.listingId as string,
          priceCredits: body.priceCredits as number,
          channel: body.channel as MarketplaceChannel | undefined,
          commissionRate: body.commissionRate as number | undefined,
          metadata: body.metadata as Record<string, unknown> | undefined,
        });
        sendJson(res, 200, {
          purchase,
          buyerBalance: ledger.getWalletBreakdown(purchase.buyerId).total,
          creatorEarnings: ledger.getBalance('CREATOR_EARNINGS', purchase.sellerId),
        });
        return;
      }

      // POST /v1/checkout/session
      if (method === 'POST' && pathname === '/v1/checkout/session') {
        const body = await readJsonBody(req);
        const amountMinor =
          typeof body.amountMinor === 'number' ? body.amountMinor : (body.amountCents as number);
        const session = await hyperswitch.createCheckoutSession({
          ownerId: body.ownerId as string,
          amountMinor,
          currency: body.currency as string,
          credits: body.credits as number,
          idempotencyKey: body.idempotencyKey as string | undefined,
          returnUrl: body.returnUrl as string | undefined,
          description: body.description as string | undefined,
          metadata: body.metadata as Record<string, unknown> | undefined,
        });
        sendJson(res, 200, { session });
        return;
      }

      sendJson(res, 404, {
        error: { code: 'NOT_FOUND', message: `Route not found: ${method} ${pathname}` },
      });
    } catch (err) {
      if (err instanceof QuantPayError) {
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
          message: err instanceof Error ? err.message : 'Unexpected server error',
        },
      });
    }
  });

  return {
    server,
    ledger,
    usageGate,
    marketplace,
    payouts,
    hyperswitch,
    openMeter,
    listen(port = Number(process.env.PORT ?? 4002), host = '127.0.0.1') {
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
      const cleanup = () => {
        if (ownsUsageGate) usageGate.close();
        if (ownsLedger) ledger.close();
      };
      return new Promise((resolve, reject) => {
        if (!server.listening) {
          cleanup();
          resolve();
          return;
        }
        server.close((err) => {
          cleanup();
          if (err) reject(err);
          else resolve();
        });
      });
    },
  };
}

// Start directly only when executed as entrypoint script.
const isDirectMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectMain) {
  const app = createQuantPayServer();
  app
    .listen()
    .then(({ url }) => {
      console.log(`[quant-pay] listening on ${url}`);
    })
    .catch((err) => {
      console.error('[quant-pay] failed to start:', err);
      process.exitCode = 1;
    });
}
