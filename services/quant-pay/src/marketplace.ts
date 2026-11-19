// ============================================================================
// QuantPay — Atomic MarketplaceLedger (85/15 & 70/30 Splits) + PayoutService
// ============================================================================
//
// INVARIANTS:
//   1. ATOMIC MULTI-LEG SETTLEMENT: Buyer debit, Creator credit (CREATOR_EARNINGS),
//      and Platform commission (PLATFORM_TREASURY) execute in ONE atomic
//      zero-sum double-entry transaction on QuantLedger.
//   2. IDEMPOTENT BY purchaseId: Replaying the same purchaseId returns the
//      original PurchaseResult with `replayed: true` and ZERO new entries.
//   3. EXACT INTEGER CONSERVATION: creatorProceeds + platformFee === priceCredits.
//   4. PAYOUT NO-OVERDRAW GUARD: Withdrawals draw ONLY from CREATOR_EARNINGS
//      (never USER_WALLET free/daily/monthly credits) and reject any amount
//      exceeding earned balance.
//   5. DAILY WITHDRAWAL CAP: Enforces per-owner UTC-day withdrawal ceiling;
//      failed payouts are atomically refunded and do not burn the daily cap.

import { randomUUID } from 'node:crypto';
import { createPayError } from './errors.js';
import {
  CONSUMPTION_ORDER,
  QuantLedger,
  type CreditBucket,
  type TransactionLeg,
} from './ledger.js';

export type MarketplaceChannel = 'quantstore' | 'quantads' | 'custom';

export const QUANTSTORE_COMMISSION_RATE = 0.15; // 85% creator / 15% platform
export const QUANTADS_COMMISSION_RATE = 0.30; // 70% creator / 30% platform

export const CHANNEL_COMMISSION_RATES: Readonly<Record<'quantstore' | 'quantads', number>> =
  Object.freeze({
    quantstore: QUANTSTORE_COMMISSION_RATE,
    quantads: QUANTADS_COMMISSION_RATE,
  });

export interface MarketplaceLedgerOptions {
  /** Platform treasury ownerId receiving commissions. Defaults to 'platform'. */
  readonly treasuryOwnerId?: string;
  /** Default commission rate in [0, 1). Defaults to 0.15 (85% creator / 15% platform). */
  readonly defaultCommissionRate?: number;
  /** Bucket order consumed from buyer wallet. Defaults to DAILY -> MONTHLY -> PURCHASED. */
  readonly buyerConsumptionOrder?: readonly CreditBucket[];
}

export interface MarketplacePurchaseInput {
  readonly purchaseId: string;
  readonly buyerId: string;
  readonly sellerId: string;
  readonly listingId: string;
  readonly priceCredits: number;
  /** Named channel preset ('quantstore' = 85/15, 'quantads' = 70/30). */
  readonly channel?: MarketplaceChannel;
  /** Explicit commission rate in [0, 1); overrides channel & default when provided. */
  readonly commissionRate?: number;
  readonly metadata?: Record<string, unknown>;
}

export interface MarketplacePurchaseResult {
  readonly purchaseId: string;
  readonly transactionId: string;
  readonly buyerId: string;
  readonly sellerId: string;
  readonly listingId: string;
  readonly channel: MarketplaceChannel;
  readonly priceCredits: number;
  readonly creatorProceeds: number;
  readonly platformFee: number;
  readonly commissionRate: number;
  readonly replayed: boolean;
  readonly createdAt: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isValidRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1;
}

export class MarketplaceLedger {
  private readonly ledger: QuantLedger;
  private readonly treasuryOwnerId: string;
  private readonly defaultCommissionRate: number;
  private readonly buyerConsumptionOrder: readonly CreditBucket[];
  private readonly resultsByPurchaseId = new Map<string, MarketplacePurchaseResult>();

  constructor(ledger: QuantLedger, options: MarketplaceLedgerOptions = {}) {
    this.ledger = ledger;
    this.treasuryOwnerId = options.treasuryOwnerId ?? 'platform';
    this.defaultCommissionRate = options.defaultCommissionRate ?? QUANTSTORE_COMMISSION_RATE;
    if (!isValidRate(this.defaultCommissionRate)) {
      throw createPayError(
        'defaultCommissionRate must be in [0, 1)',
        400,
        'INVALID_COMMISSION_RATE',
      );
    }
    this.buyerConsumptionOrder = options.buyerConsumptionOrder ?? CONSUMPTION_ORDER;
  }

  purchase(input: MarketplacePurchaseInput): MarketplacePurchaseResult {
    if (!isNonEmptyString(input?.purchaseId)) {
      throw createPayError('purchaseId is required', 400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    if (
      !isNonEmptyString(input.buyerId) ||
      !isNonEmptyString(input.sellerId) ||
      !isNonEmptyString(input.listingId)
    ) {
      throw createPayError('buyerId, sellerId, and listingId are required', 400, 'INVALID_PARTIES');
    }
    if (input.buyerId === input.sellerId) {
      throw createPayError('buyerId and sellerId must differ', 400, 'INVALID_PARTIES');
    }
    if (!isPositiveInteger(input.priceCredits)) {
      throw createPayError(
        'priceCredits must be a positive whole integer',
        400,
        'INVALID_AMOUNT',
      );
    }

    // IDEMPOTENCY: replay returns exact prior settlement without touching ledger.
    const existing = this.resultsByPurchaseId.get(input.purchaseId);
    if (existing !== undefined) {
      return Object.freeze({ ...existing, replayed: true });
    }

    const channel: MarketplaceChannel = input.channel ?? 'quantstore';
    const resolvedRate =
      input.commissionRate !== undefined
        ? input.commissionRate
        : channel === 'quantads'
          ? QUANTADS_COMMISSION_RATE
          : channel === 'quantstore'
            ? QUANTSTORE_COMMISSION_RATE
            : this.defaultCommissionRate;

    if (!isValidRate(resolvedRate)) {
      throw createPayError('commissionRate must be in [0, 1)', 400, 'INVALID_COMMISSION_RATE');
    }

    // Exact whole-credit split: platformFee = floor(price * rate), creator gets remainder.
    const platformFee = Math.floor(input.priceCredits * resolvedRate);
    const creatorProceeds = input.priceCredits - platformFee;

    // Plan buyer wallet debit (throws 402 OUT_OF_CREDITS fail-closed if insufficient).
    const buyerPlan = this.ledger.planWalletDebit(
      input.buyerId,
      input.priceCredits,
      this.buyerConsumptionOrder,
    );

    const legs: TransactionLeg[] = buyerPlan.map((slice) => ({
      account: { type: 'USER_WALLET', ownerId: input.buyerId, bucket: slice.bucket },
      signedAmount: -slice.amount,
      reason: `Marketplace purchase of ${input.listingId} (${input.purchaseId})`,
    }));

    if (creatorProceeds > 0) {
      legs.push({
        account: { type: 'CREATOR_EARNINGS', ownerId: input.sellerId, bucket: 'PURCHASED' },
        signedAmount: creatorProceeds,
        reason: `Creator revenue share for ${input.listingId} (${input.purchaseId})`,
      });
    }

    if (platformFee > 0) {
      legs.push({
        account: {
          type: 'PLATFORM_TREASURY',
          ownerId: this.treasuryOwnerId,
          bucket: 'PURCHASED',
        },
        signedAmount: platformFee,
        reason: `Platform commission (${Math.round(resolvedRate * 100)}%) for ${input.listingId}`,
      });
    }

    const tx = this.ledger.postTransaction({
      idempotencyKey: `mkt:${input.purchaseId}`,
      kind: 'marketplace_purchase',
      legs,
      metadata: {
        purchaseId: input.purchaseId,
        buyerId: input.buyerId,
        sellerId: input.sellerId,
        listingId: input.listingId,
        channel,
        commissionRate: resolvedRate,
        creatorProceeds,
        platformFee,
        ...(input.metadata ?? {}),
      },
    });

    const result: MarketplacePurchaseResult = Object.freeze({
      purchaseId: input.purchaseId,
      transactionId: tx.id,
      buyerId: input.buyerId,
      sellerId: input.sellerId,
      listingId: input.listingId,
      channel,
      priceCredits: input.priceCredits,
      creatorProceeds,
      platformFee,
      commissionRate: resolvedRate,
      replayed: tx.replayed,
      createdAt: tx.createdAt,
    });

    this.resultsByPurchaseId.set(input.purchaseId, result);
    return result;
  }

  getPurchase(purchaseId: string): MarketplacePurchaseResult | undefined {
    return this.resultsByPurchaseId.get(purchaseId);
  }
}

// ---------------------------------------------------------------------------
// PayoutService — Creator Withdrawals with No-Overdraw Guard & Daily Cap
// ---------------------------------------------------------------------------

export type PayoutMethod = 'upi' | 'bank' | 'crypto';
export type PayoutStatus = 'pending_review' | 'completed' | 'failed';

export interface PayoutDispatchInput {
  readonly payoutId: string;
  readonly ownerId: string;
  readonly amountCredits: number;
  readonly method: PayoutMethod;
  readonly destination: string;
}

export interface PayoutDispatchResult {
  readonly providerRef: string;
}

export interface PayoutRailPort {
  readonly id: string;
  isConfigured(): boolean;
  dispatch(input: PayoutDispatchInput): Promise<PayoutDispatchResult>;
}

export interface PayoutRecord {
  readonly id: string;
  readonly ownerId: string;
  readonly amountCredits: number;
  readonly method: PayoutMethod;
  readonly destination: string;
  readonly status: PayoutStatus;
  readonly providerRef?: string;
  readonly failureReason?: string;
  readonly requestedAt: string;
  readonly settledAt?: string;
  readonly replayed: boolean;
}

export interface RequestPayoutInput {
  readonly payoutId?: string;
  readonly ownerId: string;
  readonly amountCredits: number;
  readonly method: PayoutMethod;
  readonly destination: string;
}

export interface PayoutServiceOptions {
  /** Maximum credits withdrawable per owner per UTC day. Defaults to 10_000. */
  readonly dailyCapCredits?: number;
  /** Payouts >= this threshold are held in 'pending_review'. Defaults to Infinity. */
  readonly complianceHoldThreshold?: number;
  readonly generateId?: () => string;
  readonly now?: () => Date;
}

const VALID_PAYOUT_METHODS: ReadonlySet<string> = new Set<PayoutMethod>(['upi', 'bank', 'crypto']);

function utcDayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export class PayoutService {
  private readonly ledger: QuantLedger;
  private readonly rail: PayoutRailPort;
  private readonly dailyCapCredits: number;
  private readonly complianceHoldThreshold: number;
  private readonly generateId: () => string;
  private readonly now: () => Date;

  private readonly payoutsById = new Map<string, PayoutRecord>();

  constructor(ledger: QuantLedger, rail: PayoutRailPort, options: PayoutServiceOptions = {}) {
    this.ledger = ledger;
    this.rail = rail;
    this.dailyCapCredits = options.dailyCapCredits ?? 10_000;
    this.complianceHoldThreshold = options.complianceHoldThreshold ?? Number.POSITIVE_INFINITY;
    this.generateId = options.generateId ?? (() => randomUUID());
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Authoritative withdrawable earnings balance computed directly from
   * `CREATOR_EARNINGS:{ownerId}` in the immutable ledger.
   */
  getWithdrawableBalance(ownerId: string): number {
    return this.ledger.getBalance('CREATOR_EARNINGS', ownerId);
  }

  /**
   * Total non-failed payout credits requested by `ownerId` on `utcDay`.
   */
  getDailyWithdrawn(ownerId: string, utcDay?: string): number {
    const day = utcDay ?? utcDayOf(this.now());
    let sum = 0;
    for (const record of this.payoutsById.values()) {
      if (record.ownerId !== ownerId) continue;
      if (record.status === 'failed') continue;
      if (!record.requestedAt.startsWith(day)) continue;
      sum += record.amountCredits;
    }
    return sum;
  }

  /**
   * Request a creator earnings withdrawal with:
   *   1. Fail-closed rail configuration check (no debit if unconfigured).
   *   2. Strict no-overdraw guard against CREATOR_EARNINGS.
   *   3. Daily UTC withdrawal cap enforcement.
   *   4. Automatic atomic refund on terminal rail failure.
   */
  async requestPayout(input: RequestPayoutInput): Promise<PayoutRecord> {
    if (!isNonEmptyString(input?.ownerId)) {
      throw createPayError('ownerId is required', 400, 'INVALID_ACCOUNT');
    }
    if (!isPositiveInteger(input.amountCredits)) {
      throw createPayError(
        'amountCredits must be a positive whole integer',
        400,
        'INVALID_AMOUNT',
      );
    }
    if (!VALID_PAYOUT_METHODS.has(input.method)) {
      throw createPayError(
        `Invalid payout method '${String(input.method)}' (expected upi | bank | crypto)`,
        400,
        'INVALID_PAYOUT_METHOD',
      );
    }
    if (!isNonEmptyString(input.destination)) {
      throw createPayError('destination is required', 400, 'INVALID_REQUEST');
    }

    const payoutId = input.payoutId ?? this.generateId();

    // Idempotent replay by payoutId.
    const existing = this.payoutsById.get(payoutId);
    if (existing !== undefined) {
      return Object.freeze({ ...existing, replayed: true });
    }

    // 1. Fail closed before touching the ledger if rail is unconfigured.
    if (!this.rail.isConfigured()) {
      throw createPayError(
        `Payout rail '${this.rail.id}' is not configured`,
        503,
        'PROVIDER_NOT_CONFIGURED',
      );
    }

    // 2. No-overdraw guard: amount must not exceed CREATOR_EARNINGS balance.
    const withdrawable = this.getWithdrawableBalance(input.ownerId);
    if (input.amountCredits > withdrawable) {
      throw createPayError(
        `Withdrawal exceeds earned balance: requested ${input.amountCredits}, withdrawable ${withdrawable}`,
        400,
        'WITHDRAWAL_EXCEEDS_EARNED',
        { ownerId: input.ownerId, requested: input.amountCredits, withdrawable },
      );
    }

    // 3. Daily withdrawal cap guard.
    const today = utcDayOf(this.now());
    const todaysWithdrawn = this.getDailyWithdrawn(input.ownerId, today);
    if (todaysWithdrawn + input.amountCredits > this.dailyCapCredits) {
      throw createPayError(
        `Daily withdrawal cap exceeded: ${todaysWithdrawn + input.amountCredits} > ${this.dailyCapCredits}`,
        400,
        'WITHDRAWAL_LIMIT_EXCEEDED',
        {
          ownerId: input.ownerId,
          today,
          todaysWithdrawn,
          requested: input.amountCredits,
          dailyCapCredits: this.dailyCapCredits,
        },
      );
    }

    const requestedAt = this.now().toISOString();
    const holdForCompliance = input.amountCredits >= this.complianceHoldThreshold;

    // 4. Atomically move funds from CREATOR_EARNINGS -> RESERVATION_HOLD.
    this.ledger.transfer({
      idempotencyKey: `payout-reserve:${payoutId}`,
      from: { type: 'CREATOR_EARNINGS', ownerId: input.ownerId, bucket: 'PURCHASED' },
      to: { type: 'RESERVATION_HOLD', ownerId: `payout:${input.ownerId}`, bucket: 'PURCHASED' },
      amount: input.amountCredits,
      kind: 'payout_reserve',
      reason: `Reserve creator earnings for payout ${payoutId} via ${input.method}`,
    });

    if (holdForCompliance) {
      const heldRecord: PayoutRecord = Object.freeze({
        id: payoutId,
        ownerId: input.ownerId,
        amountCredits: input.amountCredits,
        method: input.method,
        destination: input.destination,
        status: 'pending_review',
        requestedAt,
        replayed: false,
      });
      this.payoutsById.set(payoutId, heldRecord);
      return heldRecord;
    }

    // 5. Dispatch to payout rail; settle to EXTERNAL_RAIL on success or refund atomically on failure.
    try {
      const { providerRef } = await this.rail.dispatch({
        payoutId,
        ownerId: input.ownerId,
        amountCredits: input.amountCredits,
        method: input.method,
        destination: input.destination,
      });

      this.ledger.transfer({
        idempotencyKey: `payout-settle:${payoutId}`,
        from: { type: 'RESERVATION_HOLD', ownerId: `payout:${input.ownerId}`, bucket: 'PURCHASED' },
        to: { type: 'EXTERNAL_RAIL', ownerId: `payout:${this.rail.id}`, bucket: 'PURCHASED' },
        amount: input.amountCredits,
        kind: 'payout_settle',
        reason: `Settled payout ${payoutId} (${providerRef})`,
      });

      const completed: PayoutRecord = Object.freeze({
        id: payoutId,
        ownerId: input.ownerId,
        amountCredits: input.amountCredits,
        method: input.method,
        destination: input.destination,
        status: 'completed',
        providerRef,
        requestedAt,
        settledAt: this.now().toISOString(),
        replayed: false,
      });
      this.payoutsById.set(payoutId, completed);
      return completed;
    } catch (err) {
      // Atomic compensating refund back to CREATOR_EARNINGS.
      this.ledger.transfer({
        idempotencyKey: `payout-refund:${payoutId}`,
        from: { type: 'RESERVATION_HOLD', ownerId: `payout:${input.ownerId}`, bucket: 'PURCHASED' },
        to: { type: 'CREATOR_EARNINGS', ownerId: input.ownerId, bucket: 'PURCHASED' },
        amount: input.amountCredits,
        kind: 'payout_refund',
        reason: `Refund failed payout ${payoutId}`,
      });

      const failureReason = err instanceof Error ? err.message : 'Payout rail failure';
      const failed: PayoutRecord = Object.freeze({
        id: payoutId,
        ownerId: input.ownerId,
        amountCredits: input.amountCredits,
        method: input.method,
        destination: input.destination,
        status: 'failed',
        failureReason,
        requestedAt,
        settledAt: this.now().toISOString(),
        replayed: false,
      });
      this.payoutsById.set(payoutId, failed);
      return failed;
    }
  }

  listPayouts(ownerId?: string): readonly PayoutRecord[] {
    const out: PayoutRecord[] = [];
    for (const record of this.payoutsById.values()) {
      if (ownerId !== undefined && record.ownerId !== ownerId) continue;
      out.push(record);
    }
    return Object.freeze(out);
  }
}
