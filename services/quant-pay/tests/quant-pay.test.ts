import { afterEach, describe, expect, it } from 'vitest';
import {
  HyperswitchAdapter,
  MarketplaceLedger,
  OpenMeterEmitter,
  PayoutService,
  QuantLedger,
  QuantPayError,
  UsageGate,
  createQuantPayServer,
  type PayoutRailPort,
  type QuantPayServerInstance,
} from '../src/index.js';

describe('QuantLedger — append-only double-entry invariants & idempotency', () => {
  it('computes all balances from immutable frozen entries and enforces zero-sum conservation', () => {
    const ledger = new QuantLedger();

    const topup = ledger.transfer({
      idempotencyKey: 'topup-alice-1',
      from: { type: 'EXTERNAL_RAIL', ownerId: 'stripe_via_hs', bucket: 'PURCHASED' },
      to: { type: 'USER_WALLET', ownerId: 'alice', bucket: 'PURCHASED' },
      amount: 500,
      kind: 'topup',
    });

    expect(topup.replayed).toBe(false);
    expect(topup.entries).toHaveLength(2);
    expect(Object.isFrozen(topup)).toBe(true);
    expect(Object.isFrozen(topup.entries[0])).toBe(true);
    expect(() => {
      (topup.entries[0] as { amount: number }).amount = 999999;
    }).toThrow(TypeError);

    expect(ledger.getBalance('USER_WALLET', 'alice')).toBe(500);
    expect(ledger.getBalance('EXTERNAL_RAIL', 'stripe_via_hs')).toBe(-500);

    // Move across all 5 account types in balanced transfers.
    ledger.transfer({
      idempotencyKey: 'hold-1',
      from: { type: 'USER_WALLET', ownerId: 'alice', bucket: 'PURCHASED' },
      to: { type: 'RESERVATION_HOLD', ownerId: 'alice', bucket: 'PURCHASED' },
      amount: 100,
      kind: 'hold',
    });
    ledger.postTransaction({
      idempotencyKey: 'settle-split-1',
      kind: 'split',
      legs: [
        { account: { type: 'RESERVATION_HOLD', ownerId: 'alice' }, signedAmount: -100 },
        { account: { type: 'CREATOR_EARNINGS', ownerId: 'bob' }, signedAmount: 85 },
        { account: { type: 'PLATFORM_TREASURY', ownerId: 'platform' }, signedAmount: 15 },
      ],
    });

    expect(ledger.getBalance('USER_WALLET', 'alice')).toBe(400);
    expect(ledger.getBalance('RESERVATION_HOLD', 'alice')).toBe(0);
    expect(ledger.getBalance('CREATOR_EARNINGS', 'bob')).toBe(85);
    expect(ledger.getBalance('PLATFORM_TREASURY', 'platform')).toBe(15);

    const report = ledger.verifyInvariants();
    expect(report.valid).toBe(true);
    expect(report.globalSum).toBe(0);
    expect(report.violations).toHaveLength(0);
  });

  it('rejects unbalanced transactions and insufficient funds atomically (zero entries appended)', () => {
    const ledger = new QuantLedger();

    expect(() =>
      ledger.postTransaction({
        idempotencyKey: 'bad-unbalanced',
        kind: 'broken',
        legs: [
          { account: { type: 'EXTERNAL_RAIL', ownerId: 'rail' }, signedAmount: -100 },
          { account: { type: 'USER_WALLET', ownerId: 'alice' }, signedAmount: 99 },
        ],
      }),
    ).toThrowError(QuantPayError);
    expect(ledger.getEntryCount()).toBe(0);

    expect(() =>
      ledger.transfer({
        idempotencyKey: 'overdraft-attempt',
        from: { type: 'USER_WALLET', ownerId: 'alice' },
        to: { type: 'PLATFORM_TREASURY', ownerId: 'platform' },
        amount: 10,
      }),
    ).toThrowError(/Insufficient credits/);
    expect(ledger.getEntryCount()).toBe(0);
    expect(ledger.getBalance('USER_WALLET', 'alice')).toBe(0);
  });

  it('strictly deduplicates replayed idempotencyKeys without double-debit or double-credit', () => {
    const ledger = new QuantLedger();

    const first = ledger.transfer({
      idempotencyKey: 'idem-topup-42',
      from: { type: 'EXTERNAL_RAIL', ownerId: 'topup' },
      to: { type: 'USER_WALLET', ownerId: 'alice' },
      amount: 250,
    });
    const entryCountAfterFirst = ledger.getEntryCount();

    const replay = ledger.transfer({
      idempotencyKey: 'idem-topup-42',
      from: { type: 'EXTERNAL_RAIL', ownerId: 'topup' },
      to: { type: 'USER_WALLET', ownerId: 'alice' },
      amount: 250,
    });

    expect(replay.replayed).toBe(true);
    expect(replay.id).toBe(first.id);
    expect(ledger.getEntryCount()).toBe(entryCountAfterFirst);
    expect(ledger.getBalance('USER_WALLET', 'alice')).toBe(250);
  });
});

describe('UsageGate — fail-closed reserve/settle/release, daily allowance, overage & expiry', () => {
  it('fails closed when balance is insufficient and opt-in overage is OFF by default', () => {
    const ledger = new QuantLedger();
    const gate = new UsageGate(ledger);

    expect(gate.getOveragePolicy('alice')).toEqual({ enabled: false, monthlyLimitCredits: 0 });

    let caught: unknown;
    try {
      gate.reserve({ ownerId: 'alice', actionKey: 'chat-1', kind: 'ai.chat', estimatedCredits: 20 });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(QuantPayError);
    expect((caught as QuantPayError).code).toBe('OUT_OF_CREDITS');
    expect((caught as QuantPayError).statusCode).toBe(402);
    expect(ledger.getEntryCount()).toBe(0);
  });

  it('tracks non-rolling daily free allowance idempotently and consumes DAILY -> MONTHLY -> PURCHASED', () => {
    let now = new Date('2026-11-20T10:00:00.000Z');
    const ledger = new QuantLedger({ now: () => now });
    const gate = new UsageGate(ledger, { defaultDailyAllowance: 100, now: () => now });

    // Grant Day 1 allowance and replay on same UTC day (must not double-grant).
    const grant1 = gate.grantDailyAllowance('alice', '2026-11-20');
    expect(grant1.grantedCredits).toBe(100);
    expect(grant1.replayed).toBe(false);

    const grant1Replay = gate.grantDailyAllowance('alice', '2026-11-20');
    expect(grant1Replay.replayed).toBe(true);
    expect(ledger.getWalletBreakdown('alice').daily).toBe(100);

    // Also add monthly (50) and purchased (200) credits.
    ledger.transfer({
      idempotencyKey: 'monthly-1',
      from: { type: 'EXTERNAL_RAIL', ownerId: 'plan', bucket: 'MONTHLY' },
      to: { type: 'USER_WALLET', ownerId: 'alice', bucket: 'MONTHLY' },
      amount: 50,
    });
    ledger.transfer({
      idempotencyKey: 'purchased-1',
      from: { type: 'EXTERNAL_RAIL', ownerId: 'topup', bucket: 'PURCHASED' },
      to: { type: 'USER_WALLET', ownerId: 'alice', bucket: 'PURCHASED' },
      amount: 200,
    });

    // Reserve 170 -> must draw 100 DAILY + 50 MONTHLY + 20 PURCHASED.
    const reserved = gate.reserve({
      ownerId: 'alice',
      actionKey: 'video-render-1',
      kind: 'ai.video',
      estimatedCredits: 170,
    });
    expect(reserved.reservation.fundingSlices).toEqual([
      { source: 'DAILY', amount: 100 },
      { source: 'MONTHLY', amount: 50 },
      { source: 'PURCHASED', amount: 20 },
    ]);
    expect(ledger.getWalletBreakdown('alice')).toMatchObject({
      daily: 0,
      monthly: 0,
      purchased: 180,
      total: 180,
      held: 170,
    });

    // Settle for actualCost = 140 -> automatic 30-credit remainder refund (20 PURCHASED + 10 MONTHLY)!
    const settled = gate.settle({ reservationId: reserved.reservation.id }, 140);
    expect(settled.chargedCredits).toBe(140);
    expect(settled.refundedCredits).toBe(30);
    expect(ledger.getWalletBreakdown('alice')).toMatchObject({
      daily: 0,
      monthly: 10,
      purchased: 200,
      total: 210,
      held: 0,
    });
    expect(ledger.getBalance('PLATFORM_TREASURY', 'usage_treasury')).toBe(140);

    // Replaying settle is an idempotent no-op.
    const settleReplay = gate.settle({ reservationId: reserved.reservation.id }, 140);
    expect(settleReplay.replayed).toBe(true);
    expect(ledger.getBalance('PLATFORM_TREASURY', 'usage_treasury')).toBe(140);

    // Day 2: give 40 daily on Day 1? First check Day 2 non-rollover after partial Day 2 use.
    now = new Date('2026-11-21T00:05:00.000Z');
    const grant2 = gate.grantDailyAllowance('alice', '2026-11-21', 80);
    expect(grant2.grantedCredits).toBe(80);
    expect(ledger.getWalletBreakdown('alice').daily).toBe(80);

    // Use 30 of Day 2 daily, leaving 50 unused.
    const r2 = gate.reserve({
      ownerId: 'alice',
      actionKey: 'chat-day2',
      kind: 'ai.chat',
      estimatedCredits: 30,
    });
    gate.settle({ reservationId: r2.reservation.id }, 30);
    expect(ledger.getWalletBreakdown('alice').daily).toBe(50);

    // Day 3 grant MUST expire the 50 unused Day 2 daily credits first (no rollover!).
    now = new Date('2026-11-22T00:05:00.000Z');
    const grant3 = gate.grantDailyAllowance('alice', '2026-11-22', 80);
    expect(grant3.expiredPriorCredits).toBe(50);
    expect(grant3.grantedCredits).toBe(80);
    expect(ledger.getWalletBreakdown('alice').daily).toBe(80);
    expect(ledger.verifyInvariants().valid).toBe(true);
  });

  it('supports explicit opt-in overage with monthly ceiling and enforces reservation expiry + release', () => {
    let nowMs = Date.parse('2026-11-20T12:00:00.000Z');
    const clock = () => new Date(nowMs);
    const ledger = new QuantLedger({ now: clock });
    const gate = new UsageGate(ledger, { now: clock, defaultTtlMs: 60_000 });

    // Top up 20 credits and opt into 50-credit monthly overage cap.
    ledger.transfer({
      idempotencyKey: 'topup-bob',
      from: { type: 'EXTERNAL_RAIL', ownerId: 'topup' },
      to: { type: 'USER_WALLET', ownerId: 'bob' },
      amount: 20,
    });
    gate.setOveragePolicy('bob', { enabled: true, monthlyLimitCredits: 50 });

    // Reserve 55 credits: 20 from USER_WALLET + 35 from OVERAGE rail.
    const r1 = gate.reserve({
      ownerId: 'bob',
      actionKey: 'overage-1',
      kind: 'ai.image',
      estimatedCredits: 55,
    });
    expect(r1.reservation.fundingSlices).toEqual([
      { source: 'PURCHASED', amount: 20 },
      { source: 'OVERAGE', amount: 35 },
    ]);
    // USER_WALLET never goes negative!
    expect(ledger.getWalletBreakdown('bob').total).toBe(0);

    // Attempting another 20-credit overage (35 + 20 = 55 > 50 cap) must fail closed.
    expect(() =>
      gate.reserve({
        ownerId: 'bob',
        actionKey: 'overage-exceed',
        kind: 'ai.chat',
        estimatedCredits: 20,
      }),
    ).toThrowError(/Overage monthly limit exceeded/);

    // Release r1 -> restores 20 to wallet and 35 to overage rail.
    const released = gate.release({ reservationId: r1.reservation.id }, 'upstream_canceled');
    expect(released.releasedCredits).toBe(55);
    expect(ledger.getWalletBreakdown('bob').total).toBe(20);
    expect(ledger.getMonthlyOverageUsed('bob', '2026-11')).toBe(0);

    // Reserve with short TTL and advance clock past expiry.
    const expiring = gate.reserve({
      ownerId: 'bob',
      actionKey: 'ttl-test',
      kind: 'ai.chat',
      estimatedCredits: 15,
      ttlMs: 10_000,
    });
    expect(ledger.getWalletBreakdown('bob').total).toBe(5);

    nowMs += 15_000;
    expect(() => gate.settle({ reservationId: expiring.reservation.id }, 10)).toThrowError(
      /expired/,
    );
    // Expired hold was automatically refunded back to Bob's wallet!
    expect(ledger.getWalletBreakdown('bob').total).toBe(20);
    expect(ledger.getWalletBreakdown('bob').held).toBe(0);
    expect(ledger.verifyInvariants().valid).toBe(true);
  });
});

describe('MarketplaceLedger (85/15 & 70/30 splits) + PayoutService', () => {
  it('executes atomic 85/15 QuantStore and 70/30 QuantAds splits with purchaseId idempotency', () => {
    const ledger = new QuantLedger();
    const marketplace = new MarketplaceLedger(ledger);

    ledger.transfer({
      idempotencyKey: 'fund-buyer',
      from: { type: 'EXTERNAL_RAIL', ownerId: 'topup' },
      to: { type: 'USER_WALLET', ownerId: 'buyer_1' },
      amount: 2500,
    });

    // QuantStore default 85% creator / 15% platform.
    const storePurchase = marketplace.purchase({
      purchaseId: 'pur-store-1',
      buyerId: 'buyer_1',
      sellerId: 'creator_1',
      listingId: 'skill-quant-coder',
      priceCredits: 1000,
    });
    expect(storePurchase.creatorProceeds).toBe(850);
    expect(storePurchase.platformFee).toBe(150);
    expect(storePurchase.replayed).toBe(false);

    // Replay same purchaseId -> no additional movement!
    const countBeforeReplay = ledger.getEntryCount();
    const storeReplay = marketplace.purchase({
      purchaseId: 'pur-store-1',
      buyerId: 'buyer_1',
      sellerId: 'creator_1',
      listingId: 'skill-quant-coder',
      priceCredits: 1000,
    });
    expect(storeReplay.replayed).toBe(true);
    expect(ledger.getEntryCount()).toBe(countBeforeReplay);

    // QuantAds 70% creator / 30% platform.
    const adsPurchase = marketplace.purchase({
      purchaseId: 'pur-ads-1',
      buyerId: 'buyer_1',
      sellerId: 'creator_1',
      listingId: 'ad-slot-home',
      priceCredits: 1000,
      channel: 'quantads',
    });
    expect(adsPurchase.creatorProceeds).toBe(700);
    expect(adsPurchase.platformFee).toBe(300);

    expect(ledger.getBalance('USER_WALLET', 'buyer_1')).toBe(500);
    expect(ledger.getBalance('CREATOR_EARNINGS', 'creator_1')).toBe(1550);
    expect(ledger.getBalance('PLATFORM_TREASURY', 'platform')).toBe(450);

    // Fail closed if buyer cannot fund next purchase (nothing credited to creator/platform).
    expect(() =>
      marketplace.purchase({
        purchaseId: 'pur-too-expensive',
        buyerId: 'buyer_1',
        sellerId: 'creator_1',
        listingId: 'pro-pack',
        priceCredits: 600,
      }),
    ).toThrowError(/Insufficient credits/);
    expect(ledger.getBalance('CREATOR_EARNINGS', 'creator_1')).toBe(1550);
    expect(ledger.verifyInvariants().valid).toBe(true);
  });

  it('enforces PayoutService no-overdraw guard, daily cap, and atomic refund on rail failure', async () => {
    const ledger = new QuantLedger();
    const marketplace = new MarketplaceLedger(ledger);
    let shouldFailRail = false;

    const fakeRail: PayoutRailPort = {
      id: 'upi-test-rail',
      isConfigured: () => true,
      async dispatch(input) {
        if (shouldFailRail) {
          throw new Error('Upstream UPI gateway timeout');
        }
        return { providerRef: `upi_ref_${input.payoutId}` };
      },
    };

    const payouts = new PayoutService(ledger, fakeRail, { dailyCapCredits: 1000 });

    // Fund buyer and execute sale -> creator_1 earns 1700 credits.
    ledger.transfer({
      idempotencyKey: 'fund-b',
      from: { type: 'EXTERNAL_RAIL', ownerId: 'topup' },
      to: { type: 'USER_WALLET', ownerId: 'buyer_x' },
      amount: 2000,
    });
    marketplace.purchase({
      purchaseId: 'sale-big',
      buyerId: 'buyer_x',
      sellerId: 'creator_1',
      listingId: 'bundle-1',
      priceCredits: 2000,
    });
    // Also give creator_1 5000 USER_WALLET credits to prove payouts NEVER overdraw USER_WALLET.
    ledger.transfer({
      idempotencyKey: 'wallet-c1',
      from: { type: 'EXTERNAL_RAIL', ownerId: 'topup' },
      to: { type: 'USER_WALLET', ownerId: 'creator_1' },
      amount: 5000,
    });

    expect(payouts.getWithdrawableBalance('creator_1')).toBe(1700);

    // No-overdraw guard: trying to withdraw 2000 (> 1700 earned) fails even though wallet has 5000.
    await expect(
      payouts.requestPayout({
        ownerId: 'creator_1',
        amountCredits: 2000,
        method: 'upi',
        destination: 'creator@upi',
      }),
    ).rejects.toThrowError(/exceeds earned balance/);

    // Successful payout of 600 within daily cap of 1000.
    const p1 = await payouts.requestPayout({
      payoutId: 'po-1',
      ownerId: 'creator_1',
      amountCredits: 600,
      method: 'upi',
      destination: 'creator@upi',
    });
    expect(p1.status).toBe('completed');
    expect(p1.providerRef).toBe('upi_ref_po-1');
    expect(payouts.getWithdrawableBalance('creator_1')).toBe(1100);

    // Daily withdrawal cap guard: 600 + 500 = 1100 > 1000 cap.
    await expect(
      payouts.requestPayout({
        payoutId: 'po-over-cap',
        ownerId: 'creator_1',
        amountCredits: 500,
        method: 'upi',
        destination: 'creator@upi',
      }),
    ).rejects.toThrowError(/Daily withdrawal cap exceeded/);

    // Rail failure: must refund atomically and NOT consume remaining 400 daily cap.
    shouldFailRail = true;
    const failed = await payouts.requestPayout({
      payoutId: 'po-fail',
      ownerId: 'creator_1',
      amountCredits: 400,
      method: 'upi',
      destination: 'creator@upi',
    });
    expect(failed.status).toBe('failed');
    expect(payouts.getWithdrawableBalance('creator_1')).toBe(1100);
    expect(payouts.getDailyWithdrawn('creator_1')).toBe(600);

    // Retry with working rail succeeds for the remaining 400 daily cap.
    shouldFailRail = false;
    const p2 = await payouts.requestPayout({
      payoutId: 'po-2',
      ownerId: 'creator_1',
      amountCredits: 400,
      method: 'upi',
      destination: 'creator@upi',
    });
    expect(p2.status).toBe('completed');
    expect(payouts.getWithdrawableBalance('creator_1')).toBe(700);
    expect(ledger.verifyInvariants().valid).toBe(true);
  });
});

describe('HyperswitchAdapter (fail-closed + HMAC-SHA256) & OpenMeterEmitter', () => {
  it('fails closed with 503 PROVIDER_NOT_CONFIGURED when HYPERSWITCH_API_KEY is unset', async () => {
    const adapter = new HyperswitchAdapter({ apiKey: '', webhookSecret: '' });
    expect(adapter.isConfigured()).toBe(false);

    await expect(
      adapter.createCheckoutSession({
        ownerId: 'alice',
        amountMinor: 1000,
        currency: 'USD',
        credits: 1000,
      }),
    ).rejects.toMatchObject({ statusCode: 503, code: 'PROVIDER_NOT_CONFIGURED' });
  });

  it('calls Hyperswitch /payments cleanly when configured and verifies HMAC-SHA256 webhooks', async () => {
    const captured: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      captured.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(
        JSON.stringify({
          payment_id: 'pay_hs_12345',
          client_secret: 'cs_secret_xyz',
          status: 'requires_payment_method',
          payment_link: { link: 'https://checkout.hyperswitch.io/link/pay_hs_12345' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const secret = 'whsec_quant_test_secret_2026';
    const adapter = new HyperswitchAdapter({
      apiKey: 'snd_test_key_abc',
      baseUrl: 'https://sandbox.hyperswitch.io',
      webhookSecret: secret,
      fetchImpl: mockFetch,
    });

    expect(adapter.isConfigured()).toBe(true);
    const session = await adapter.createCheckoutSession({
      ownerId: 'alice',
      amountMinor: 1999,
      currency: 'usd',
      credits: 2000,
      idempotencyKey: 'hs-idem-1',
    });

    expect(session.sessionId).toBe('pay_hs_12345');
    expect(session.checkoutUrl).toBe('https://checkout.hyperswitch.io/link/pay_hs_12345');
    expect(session.currency).toBe('USD');
    expect(captured[0]?.headers['api-key']).toBe('snd_test_key_abc');
    expect(captured[0]?.headers['idempotency-key']).toBe('hs-idem-1');

    const rawWebhook = JSON.stringify({ event_id: 'evt_1', payment_id: 'pay_hs_12345' });
    const validSig = HyperswitchAdapter.computeWebhookSignature(rawWebhook, secret);

    expect(adapter.verifyWebhookSignature(rawWebhook, validSig)).toBe(true);
    expect(adapter.verifyWebhookSignature(rawWebhook, `sha256=${validSig}`)).toBe(true);
    expect(adapter.verifyWebhookSignature(`${rawWebhook} `, validSig)).toBe(false);
    expect(adapter.verifyWebhookSignature(rawWebhook, 'deadbeef')).toBe(false);
    expect(adapter.verifyWebhookSignature(rawWebhook, validSig, 'wrong_secret')).toBe(false);
    expect(adapter.verifyWebhookSignature(rawWebhook, '')).toBe(false);
  });

  it('batches CloudEvents 1.0 events in OpenMeterEmitter and flushes remotely', async () => {
    const sentBatches: unknown[] = [];
    const emitter = new OpenMeterEmitter({
      baseUrl: 'https://openmeter.local',
      apiKey: 'om_key_123',
      fetchImpl: async (_url, init) => {
        sentBatches.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 204 });
      },
    });

    emitter.emit({ type: 'quant.ai.tokens', subject: 'alice', data: { tokens: 1200 } });
    emitter.emit({ type: 'quant.ai.tokens', subject: 'bob', data: { tokens: 500 } });
    expect(emitter.pendingCount()).toBe(2);

    const flushed = await emitter.flush();
    expect(flushed.flushedCount).toBe(2);
    expect(flushed.deliveredRemote).toBe(true);
    expect(emitter.pendingCount()).toBe(0);
    expect(sentBatches).toHaveLength(1);
    expect((sentBatches[0] as Array<{ specversion: string }>)[0]?.specversion).toBe('1.0');
  });
});

describe('QuantPay HTTP server — live end-to-end integration on ephemeral port', () => {
  let app: QuantPayServerInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('serves wallet, topup, reserve/settle/release, marketplace split, checkout fail-closed & /mcp', async () => {
    app = createQuantPayServer({
      hyperswitchOptions: { apiKey: '' },
    });
    const { url } = await app.listen(0);

    // 1. Health check.
    const healthRes = await fetch(`${url}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      status: string;
      service: string;
      invariantsValid: boolean;
      hyperswitchConfigured: boolean;
    };
    expect(health.status).toBe('ok');
    expect(health.service).toBe('quant-pay');
    expect(health.invariantsValid).toBe(true);
    expect(health.hyperswitchConfigured).toBe(false);

    // 2. Fail-closed usage reserve on empty wallet -> 402 OUT_OF_CREDITS.
    const deniedRes = await fetch(`${url}/v1/usage/reserve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ownerId: 'alice',
        actionKey: 'act-fail',
        kind: 'ai.chat',
        estimatedCredits: 50,
      }),
    });
    expect(deniedRes.status).toBe(402);
    const deniedBody = (await deniedRes.json()) as { error: { code: string } };
    expect(deniedBody.error.code).toBe('OUT_OF_CREDITS');

    // 3. Topup wallet + idempotent replay.
    const topupPayload = {
      ownerId: 'alice',
      amount: 1000,
      idempotencyKey: 'http-topup-1',
    };
    const topup1 = await fetch(`${url}/v1/wallets/topup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(topupPayload),
    });
    expect(topup1.status).toBe(200);
    expect(((await topup1.json()) as { balance: { total: number } }).balance.total).toBe(1000);

    const topup2 = await fetch(`${url}/v1/wallets/topup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(topupPayload),
    });
    expect(topup2.status).toBe(200);
    const topup2Body = (await topup2.json()) as { replayed: boolean; balance: { total: number } };
    expect(topup2Body.replayed).toBe(true);
    expect(topup2Body.balance.total).toBe(1000);

    // 4. Reserve 100 -> Settle 35 -> 65 automatically refunded + OpenMeter emitted.
    const resRes = await fetch(`${url}/v1/usage/reserve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ownerId: 'alice',
        actionKey: 'act-chat-1',
        kind: 'ai.chat',
        estimatedCredits: 100,
      }),
    });
    expect(resRes.status).toBe(200);
    const resBody = (await resRes.json()) as {
      reservation: { id: string };
      availableBalance: number;
    };
    expect(resBody.availableBalance).toBe(900);

    const settleRes = await fetch(`${url}/v1/usage/settle`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reservationId: resBody.reservation.id, actualCost: 35 }),
    });
    expect(settleRes.status).toBe(200);
    const settleBody = (await settleRes.json()) as {
      refundedCredits: number;
      balance: { total: number };
    };
    expect(settleBody.refundedCredits).toBe(65);
    expect(settleBody.balance.total).toBe(965);
    expect(app.openMeter.pendingCount()).toBe(1);

    // 5. Reserve 40 -> Release -> full 40 restored.
    const relReserve = await fetch(`${url}/v1/usage/reserve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ownerId: 'alice',
        actionKey: 'act-release-1',
        kind: 'ai.image',
        estimatedCredits: 40,
      }),
    });
    const relReserveBody = (await relReserve.json()) as { reservation: { id: string } };
    const releaseRes = await fetch(`${url}/v1/usage/release`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reservationId: relReserveBody.reservation.id, reason: 'aborted' }),
    });
    expect(releaseRes.status).toBe(200);
    expect(((await releaseRes.json()) as { balance: { total: number } }).balance.total).toBe(965);

    // 6. Marketplace purchase 85/15 split.
    const mktRes = await fetch(`${url}/v1/marketplace/purchase`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        purchaseId: 'http-pur-1',
        buyerId: 'alice',
        sellerId: 'dev_creator',
        listingId: 'quant-plugin-pro',
        priceCredits: 200,
      }),
    });
    expect(mktRes.status).toBe(200);
    const mktBody = (await mktRes.json()) as {
      purchase: { creatorProceeds: number; platformFee: number };
      buyerBalance: number;
      creatorEarnings: number;
    };
    expect(mktBody.purchase.creatorProceeds).toBe(170);
    expect(mktBody.purchase.platformFee).toBe(30);
    expect(mktBody.buyerBalance).toBe(765);
    expect(mktBody.creatorEarnings).toBe(170);

    // 7. GET /v1/wallets/:ownerId reflects derived balances.
    const walletRes = await fetch(`${url}/v1/wallets/dev_creator`);
    expect(walletRes.status).toBe(200);
    const walletBody = (await walletRes.json()) as { earned: number; balance: { total: number } };
    expect(walletBody.earned).toBe(170);
    expect(walletBody.balance.total).toBe(0);

    // 8. POST /v1/checkout/session fails closed with 503 when Hyperswitch is unconfigured.
    const checkoutRes = await fetch(`${url}/v1/checkout/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ownerId: 'alice',
        amountMinor: 500,
        currency: 'USD',
        credits: 500,
      }),
    });
    expect(checkoutRes.status).toBe(503);
    expect(((await checkoutRes.json()) as { error: { code: string } }).error.code).toBe(
      'PROVIDER_NOT_CONFIGURED',
    );

    // 9. GET /mcp exposes typed MCP tool descriptors.
    const mcpRes = await fetch(`${url}/mcp`);
    expect(mcpRes.status).toBe(200);
    const mcpBody = (await mcpRes.json()) as {
      service: string;
      tools: Array<{ name: string; category: string }>;
    };
    expect(mcpBody.service).toBe('quant-pay');
    expect(mcpBody.tools.length).toBeGreaterThanOrEqual(5);
    expect(mcpBody.tools.some((t) => t.name === 'quant_pay_reserve_usage')).toBe(true);
    expect(app.ledger.verifyInvariants().valid).toBe(true);
  });
});
