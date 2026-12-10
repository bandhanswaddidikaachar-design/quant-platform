// ============================================================================
// QuantPay — Fail-Closed UsageGate (estimate -> reserve -> settle | release)
// ============================================================================
//
// INVARIANTS:
//   1. FAIL CLOSED: No metered action proceeds without a prior reservation.
//   2. OPT-IN OVERAGE OFF BY DEFAULT: If available wallet balance < estimate
//      and overage is disabled (the default), reserve() rejects with 402
//      OUT_OF_CREDITS without mutating the ledger.
//   3. DAILY FREE ALLOWANCE: Non-rolling, idempotent per (ownerId, UTC day).
//      Re-granting on the same UTC day is a no-op; granting on a new UTC day
//      expires unused prior daily remainder first via an immutable ledger entry.
//   4. BUCKET CONSUMPTION ORDER: DAILY -> MONTHLY -> PURCHASED.
//   5. AUTOMATIC REMAINDER REFUND: Settling for actualCost < estimatedCost
//      atomically refunds (estimatedCost - actualCost) back to the exact source
//      sources (overage first, then PURCHASED -> MONTHLY -> DAILY).
//   6. RESERVATION EXPIRY: Expired reservations are automatically released back
//      to the user's wallet and cannot be settled.
//   7. DURABLE SQLITE WAL BACKING: Reservations & overage policies persist
//      across process restarts via Node 24 `node:sqlite` WAL storage.

import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createPayError } from './errors.js';
import {
  CONSUMPTION_ORDER,
  QuantLedger,
  openQuantPayDatabase,
  runInSqliteTransaction,
  type CreditBucket,
  type TransactionLeg,
} from './ledger.js';

export type MeteredActionKind =
  | 'ai.chat'
  | 'ai.embed'
  | 'ai.image'
  | 'ai.video'
  | 'compute.microvm'
  | 'storage.gb_month'
  | 'mail.send'
  | 'custom';

export interface MeteredAction {
  readonly kind: MeteredActionKind | string;
  /** Units of the action (e.g. 1k tokens, 1 image, 1 minute). Defaults to 1. */
  readonly quantity?: number;
  /** Optional explicit whole-credit override when caller computes exact estimate. */
  readonly estimatedCredits?: number;
}

export interface ReserveUsageInput extends MeteredAction {
  readonly ownerId: string;
  /** Stable idempotency key for this metered action. */
  readonly actionKey: string;
  /** Optional reservation TTL in ms (defaults to gate defaultTtlMs). */
  readonly ttlMs?: number;
  readonly metadata?: Record<string, unknown>;
}

export interface OveragePolicy {
  readonly enabled: boolean;
  readonly monthlyLimitCredits: number;
}

export const DEFAULT_OVERAGE_POLICY: OveragePolicy = Object.freeze({
  enabled: false,
  monthlyLimitCredits: 0,
});

export interface FundingSlice {
  readonly source: CreditBucket | 'OVERAGE';
  readonly amount: number;
}

export type ReservationStatus = 'OPEN' | 'SETTLED' | 'RELEASED' | 'EXPIRED';

export interface UsageReservation {
  readonly id: string;
  readonly ownerId: string;
  readonly actionKey: string;
  readonly kind: string;
  readonly estimatedCost: number;
  readonly actualCost?: number;
  readonly refundedCredits?: number;
  readonly status: ReservationStatus;
  readonly fundingSlices: readonly FundingSlice[];
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly settledAt?: string;
  readonly releasedAt?: string;
  readonly releaseReason?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ReserveResult {
  readonly reservation: UsageReservation;
  readonly replayed: boolean;
  readonly availableBalance: number;
}

export interface SettleResult {
  readonly reservation: UsageReservation;
  readonly replayed: boolean;
  readonly chargedCredits: number;
  readonly refundedCredits: number;
}

export interface ReleaseResult {
  readonly reservation: UsageReservation;
  readonly replayed: boolean;
  readonly releasedCredits: number;
}

export interface DailyGrantResult {
  readonly ownerId: string;
  readonly utcDay: string;
  readonly grantedCredits: number;
  readonly expiredPriorCredits: number;
  readonly replayed: boolean;
}

export interface UsageSettlementHookEvent {
  readonly reservationId: string;
  readonly ownerId: string;
  readonly actionKey: string;
  readonly kind: string;
  readonly actualCost: number;
  readonly estimatedCost: number;
  readonly settledAt: string;
}

export interface UsageGateOptions {
  readonly defaultDailyAllowance?: number;
  readonly defaultTtlMs?: number;
  readonly treasuryOwnerId?: string;
  readonly pricingTable?: Readonly<Record<string, number>>;
  readonly generateId?: () => string;
  readonly now?: () => Date;
  readonly onSettled?: (event: UsageSettlementHookEvent) => void;
  /**
   * Optional dedicated SQLite WAL path. When omitted, UsageGate shares the
   * QuantLedger's durable SQLite database so ledger + reservations commit atomically.
   */
  readonly sqlitePath?: string;
  readonly db?: DatabaseSync;
}

interface SqliteOverageRow {
  owner_id: string;
  enabled: number;
  monthly_limit_credits: number;
}

interface SqliteReservationRow {
  id: string;
  owner_id: string;
  action_key: string;
  kind: string;
  estimated_cost: number;
  actual_cost: number | null;
  refunded_credits: number | null;
  status: ReservationStatus;
  funding_slices_json: string;
  created_at: string;
  expires_at: string;
  settled_at: string | null;
  released_at: string | null;
  release_reason: string | null;
  metadata_json: string | null;
}

export const DEFAULT_PRICING_TABLE: Readonly<Record<string, number>> = Object.freeze({
  'ai.chat': 5,
  'ai.embed': 1,
  'ai.image': 25,
  'ai.video': 150,
  'compute.microvm': 10,
  'storage.gb_month': 2,
  'mail.send': 1,
  custom: 1,
});

const UTC_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function formatUtcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function formatUtcMonth(date: Date): string {
  return date.toISOString().slice(0, 7);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function rowToReservation(row: SqliteReservationRow): UsageReservation {
  const slices = (JSON.parse(row.funding_slices_json) as FundingSlice[]).map((s) =>
    Object.freeze({ source: s.source, amount: s.amount }),
  );
  const metadata =
    row.metadata_json !== null
      ? Object.freeze(JSON.parse(row.metadata_json) as Record<string, unknown>)
      : undefined;

  return Object.freeze({
    id: row.id,
    ownerId: row.owner_id,
    actionKey: row.action_key,
    kind: row.kind,
    estimatedCost: row.estimated_cost,
    ...(row.actual_cost !== null ? { actualCost: row.actual_cost } : {}),
    ...(row.refunded_credits !== null ? { refundedCredits: row.refunded_credits } : {}),
    status: row.status,
    fundingSlices: Object.freeze(slices),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    ...(row.settled_at !== null ? { settledAt: row.settled_at } : {}),
    ...(row.released_at !== null ? { releasedAt: row.released_at } : {}),
    ...(row.release_reason !== null ? { releaseReason: row.release_reason } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  });
}

export class UsageGate {
  private readonly ledger: QuantLedger;
  private readonly defaultDailyAllowance: number;
  private readonly defaultTtlMs: number;
  private readonly treasuryOwnerId: string;
  private readonly pricingTable: Record<string, number>;
  private readonly generateId: () => string;
  private readonly now: () => Date;
  private readonly onSettled?: (event: UsageSettlementHookEvent) => void;
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private closed = false;

  private readonly overagePolicies = new Map<string, OveragePolicy>();
  private readonly reservationsById = new Map<string, UsageReservation>();
  private readonly reservationIdByOwnerAction = new Map<string, string>();

  constructor(ledger: QuantLedger, options: UsageGateOptions = {}) {
    this.ledger = ledger;
    this.defaultDailyAllowance = options.defaultDailyAllowance ?? 100;
    this.defaultTtlMs = options.defaultTtlMs ?? 5 * 60 * 1000; // 5 minutes
    this.treasuryOwnerId = options.treasuryOwnerId ?? 'usage_treasury';
    this.pricingTable = { ...DEFAULT_PRICING_TABLE, ...(options.pricingTable ?? {}) };
    this.generateId = options.generateId ?? (() => randomUUID());
    this.now = options.now ?? (() => new Date());
    this.onSettled = options.onSettled;

    if (options.db) {
      this.db = options.db;
      this.ownsDb = false;
    } else if (options.sqlitePath !== undefined) {
      this.db = openQuantPayDatabase(options.sqlitePath);
      this.ownsDb = true;
    } else {
      this.db = ledger.getDatabase();
      this.ownsDb = false;
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS quant_usage_overage_policies (
        owner_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        monthly_limit_credits INTEGER NOT NULL CHECK (monthly_limit_credits >= 0),
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS quant_usage_reservations (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        action_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        estimated_cost INTEGER NOT NULL CHECK (estimated_cost >= 0),
        actual_cost INTEGER,
        refunded_credits INTEGER,
        status TEXT NOT NULL CHECK (status IN ('OPEN', 'SETTLED', 'RELEASED', 'EXPIRED')),
        funding_slices_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        settled_at TEXT,
        released_at TEXT,
        release_reason TEXT,
        metadata_json TEXT,
        UNIQUE (owner_id, action_key)
      );

      CREATE INDEX IF NOT EXISTS idx_usage_reservations_owner_status
        ON quant_usage_reservations(owner_id, status);
    `);

    this.hydrateFromDatabase();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.ownsDb) {
      this.db.close();
    }
  }

  private hydrateFromDatabase(): void {
    const policyRows = this.db
      .prepare('SELECT owner_id, enabled, monthly_limit_credits FROM quant_usage_overage_policies')
      .all() as unknown as SqliteOverageRow[];

    for (const row of policyRows) {
      this.overagePolicies.set(
        row.owner_id,
        Object.freeze({
          enabled: row.enabled === 1,
          monthlyLimitCredits: row.monthly_limit_credits,
        }),
      );
    }

    const resRows = this.db
      .prepare(
        `SELECT id, owner_id, action_key, kind, estimated_cost, actual_cost, refunded_credits,
                status, funding_slices_json, created_at, expires_at, settled_at,
                released_at, release_reason, metadata_json
           FROM quant_usage_reservations
          ORDER BY created_at ASC, id ASC`,
      )
      .all() as unknown as SqliteReservationRow[];

    for (const row of resRows) {
      const reservation = rowToReservation(row);
      this.reservationsById.set(reservation.id, reservation);
      this.reservationIdByOwnerAction.set(
        this.ownerActionKey(reservation.ownerId, reservation.actionKey),
        reservation.id,
      );
    }
  }

  private ownerActionKey(ownerId: string, actionKey: string): string {
    return `${ownerId}::${actionKey}`;
  }

  /**
   * Read an owner's opt-in overage policy. Always defaults to OFF (fail closed).
   */
  getOveragePolicy(ownerId: string): OveragePolicy {
    return this.overagePolicies.get(ownerId) ?? DEFAULT_OVERAGE_POLICY;
  }

  /**
   * Explicitly configure an owner's opt-in overage policy.
   */
  setOveragePolicy(
    ownerId: string,
    policy: { enabled: boolean; monthlyLimitCredits?: number },
  ): OveragePolicy {
    if (!isNonEmptyString(ownerId)) {
      throw createPayError('ownerId is required', 400, 'INVALID_ACCOUNT');
    }
    const enabled = policy.enabled === true;
    const limit = enabled ? (policy.monthlyLimitCredits ?? 0) : 0;
    if (!isNonNegativeInteger(limit)) {
      throw createPayError(
        'monthlyLimitCredits must be a non-negative whole integer',
        400,
        'INVALID_OVERAGE_LIMIT',
      );
    }

    const nowIso = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO quant_usage_overage_policies (owner_id, enabled, monthly_limit_credits, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(owner_id) DO UPDATE SET
           enabled = excluded.enabled,
           monthly_limit_credits = excluded.monthly_limit_credits,
           updated_at = excluded.updated_at`,
      )
      .run(ownerId, enabled ? 1 : 0, limit, nowIso);

    const frozen: OveragePolicy = Object.freeze({ enabled, monthlyLimitCredits: limit });
    this.overagePolicies.set(ownerId, frozen);
    return frozen;
  }

  /**
   * Grant the non-rolling daily free allowance for `(ownerId, utcDay)`.
   *
   * Idempotent: calling twice for the same `(ownerId, utcDay)` is a no-op.
   * Non-rollover: expires any unused prior DAILY remainder back to EXTERNAL_RAIL
   * before granting today's allowance, keeping `SUM(entries) === 0`.
   */
  grantDailyAllowance(
    ownerId: string,
    utcDay?: string,
    allowanceOverride?: number,
  ): DailyGrantResult {
    if (!isNonEmptyString(ownerId)) {
      throw createPayError('ownerId is required', 400, 'INVALID_ACCOUNT');
    }
    const day = utcDay ?? formatUtcDay(this.now());
    if (!UTC_DAY_RE.test(day)) {
      throw createPayError('utcDay must be YYYY-MM-DD', 400, 'INVALID_UTC_DAY');
    }

    const allowance = allowanceOverride ?? this.defaultDailyAllowance;
    if (!isNonNegativeInteger(allowance)) {
      throw createPayError(
        'daily allowance must be a non-negative whole integer',
        400,
        'INVALID_AMOUNT',
      );
    }

    const grantKey = `daily-grant:${ownerId}:${day}`;
    const existingGrant = this.ledger.getTransaction(grantKey);
    if (existingGrant !== undefined) {
      const granted = existingGrant.entries
        .filter((e) => e.accountType === 'USER_WALLET' && e.signedAmount > 0)
        .reduce((acc, e) => acc + e.signedAmount, 0);
      return Object.freeze({
        ownerId,
        utcDay: day,
        grantedCredits: granted,
        expiredPriorCredits: 0,
        replayed: true,
      });
    }

    // Release any expired open holds for this owner first so expired daily holds
    // don't distort daily expiry accounting.
    this.expireStaleReservationsForOwner(ownerId);

    // Non-rollover: expire unused prior DAILY remainder via an immutable entry.
    const priorDaily = this.ledger.getBalance('USER_WALLET', ownerId, 'DAILY');
    if (priorDaily > 0) {
      this.ledger.transfer({
        idempotencyKey: `daily-expiry:${ownerId}:${day}`,
        from: { type: 'USER_WALLET', ownerId, bucket: 'DAILY' },
        to: { type: 'EXTERNAL_RAIL', ownerId: 'daily_expiry', bucket: 'DAILY' },
        amount: priorDaily,
        kind: 'daily_expiry',
        reason: `Expire unused daily allowance prior to ${day}`,
        metadata: { utcDay: day },
      });
    }

    if (allowance > 0) {
      this.ledger.transfer({
        idempotencyKey: grantKey,
        from: { type: 'EXTERNAL_RAIL', ownerId: 'daily_grant', bucket: 'DAILY' },
        to: { type: 'USER_WALLET', ownerId, bucket: 'DAILY' },
        amount: allowance,
        kind: 'daily_grant',
        reason: `Daily free allowance for ${day}`,
        metadata: { utcDay: day },
      });
    }

    return Object.freeze({
      ownerId,
      utcDay: day,
      grantedCredits: allowance,
      expiredPriorCredits: priorDaily,
      replayed: false,
    });
  }

  /**
   * Deterministically estimate whole-credit cost for a metered action.
   */
  estimate(action: MeteredAction): number {
    if (action.estimatedCredits !== undefined) {
      if (!isNonNegativeInteger(action.estimatedCredits)) {
        throw createPayError(
          'estimatedCredits must be a non-negative whole integer',
          400,
          'INVALID_AMOUNT',
        );
      }
      return action.estimatedCredits;
    }

    const quantity = action.quantity ?? 1;
    if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0) {
      throw createPayError('quantity must be a positive finite number', 400, 'INVALID_AMOUNT');
    }

    const unitCost = this.pricingTable[action.kind] ?? this.pricingTable.custom ?? 1;
    return Math.ceil(unitCost * quantity);
  }

  /**
   * Step 1 of fail-closed metering: reserve credits into `RESERVATION_HOLD`.
   *
   * - Idempotent by `(ownerId, actionKey)` (persisted across restarts).
   * - Automatically sweeps expired reservations for `ownerId` first.
   * - Consumes buckets in fixed order: `DAILY -> MONTHLY -> PURCHASED`.
   * - Fails closed (`402 OUT_OF_CREDITS`) when wallet balance is insufficient
   *   and overage is OFF (the default).
   */
  reserve(input: ReserveUsageInput): ReserveResult {
    if (!isNonEmptyString(input?.ownerId)) {
      throw createPayError('ownerId is required', 400, 'INVALID_ACCOUNT');
    }
    if (!isNonEmptyString(input.actionKey)) {
      throw createPayError('actionKey is required', 400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    if (!isNonEmptyString(input.kind)) {
      throw createPayError('action kind is required', 400, 'INVALID_REQUEST');
    }

    // Reclaim any expired holds for this owner before checking balance.
    this.expireStaleReservationsForOwner(input.ownerId);

    // IDEMPOTENCY: replay returns existing reservation without double-holding.
    const existingId = this.reservationIdByOwnerAction.get(
      this.ownerActionKey(input.ownerId, input.actionKey),
    );
    if (existingId !== undefined) {
      const existing = this.reservationsById.get(existingId)!;
      return Object.freeze({
        reservation: existing,
        replayed: true,
        availableBalance: this.ledger.getWalletBreakdown(input.ownerId).total,
      });
    }

    const estimatedCost = this.estimate(input);
    const ttlMs = input.ttlMs ?? this.defaultTtlMs;
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw createPayError('ttlMs must be a positive number', 400, 'INVALID_REQUEST');
    }

    const breakdown = this.ledger.getWalletBreakdown(input.ownerId);
    const fundingSlices: FundingSlice[] = [];
    const legs: TransactionLeg[] = [];

    if (estimatedCost > 0) {
      const walletAvailable = breakdown.total;
      const walletDraw = Math.min(walletAvailable, estimatedCost);
      const shortfall = estimatedCost - walletDraw;

      if (shortfall > 0) {
        const policy = this.getOveragePolicy(input.ownerId);
        if (!policy.enabled) {
          throw createPayError(
            `Insufficient credits for '${input.kind}': needs ${estimatedCost}, available ${walletAvailable} (overage is disabled)`,
            402,
            'OUT_OF_CREDITS',
            {
              ownerId: input.ownerId,
              needed: estimatedCost,
              available: walletAvailable,
              overageEnabled: false,
            },
          );
        }

        const utcMonth = formatUtcMonth(this.now());
        const usedThisMonth = this.ledger.getMonthlyOverageUsed(input.ownerId, utcMonth);
        if (usedThisMonth + shortfall > policy.monthlyLimitCredits) {
          throw createPayError(
            `Overage monthly limit exceeded: used ${usedThisMonth} + shortfall ${shortfall} > limit ${policy.monthlyLimitCredits}`,
            402,
            'OVERAGE_LIMIT_EXCEEDED',
            {
              ownerId: input.ownerId,
              usedThisMonth,
              shortfall,
              monthlyLimitCredits: policy.monthlyLimitCredits,
            },
          );
        }
      }

      if (walletDraw > 0) {
        const plan = this.ledger.planWalletDebit(input.ownerId, walletDraw, CONSUMPTION_ORDER);
        for (const slice of plan) {
          fundingSlices.push(Object.freeze({ source: slice.bucket, amount: slice.amount }));
          legs.push({
            account: { type: 'USER_WALLET', ownerId: input.ownerId, bucket: slice.bucket },
            signedAmount: -slice.amount,
            reason: `Reserve for ${input.kind} (${input.actionKey})`,
          });
        }
      }

      if (shortfall > 0) {
        fundingSlices.push(Object.freeze({ source: 'OVERAGE', amount: shortfall }));
        legs.push({
          account: {
            type: 'EXTERNAL_RAIL',
            ownerId: `overage:${input.ownerId}`,
            bucket: 'PURCHASED',
          },
          signedAmount: -shortfall,
          reason: `Opt-in overage reserve for ${input.kind} (${input.actionKey})`,
        });
      }

      legs.push({
        account: { type: 'RESERVATION_HOLD', ownerId: input.ownerId, bucket: 'PURCHASED' },
        signedAmount: estimatedCost,
        reason: `Hold for ${input.kind} (${input.actionKey})`,
      });
    }

    const nowDate = this.now();
    const reservationId = this.generateId();
    const createdAt = nowDate.toISOString();
    const expiresAt = new Date(nowDate.getTime() + ttlMs).toISOString();
    const frozenMetadata = input.metadata ? Object.freeze({ ...input.metadata }) : undefined;

    const reservation: UsageReservation = Object.freeze({
      id: reservationId,
      ownerId: input.ownerId,
      actionKey: input.actionKey,
      kind: input.kind,
      estimatedCost,
      status: 'OPEN',
      fundingSlices: Object.freeze(fundingSlices),
      createdAt,
      expiresAt,
      ...(frozenMetadata !== undefined ? { metadata: frozenMetadata } : {}),
    });

    runInSqliteTransaction(this.db, () => {
      if (estimatedCost > 0) {
        this.ledger.postTransaction({
          idempotencyKey: `reserve:${input.ownerId}:${input.actionKey}`,
          kind: 'usage_reserve',
          legs,
          metadata: {
            actionKey: input.actionKey,
            actionKind: input.kind,
            ...(input.metadata ?? {}),
          },
        });
      }

      this.db
        .prepare(
          `INSERT INTO quant_usage_reservations (
            id, owner_id, action_key, kind, estimated_cost, actual_cost, refunded_credits,
            status, funding_slices_json, created_at, expires_at, settled_at,
            released_at, release_reason, metadata_json
          ) VALUES (?, ?, ?, ?, ?, NULL, NULL, 'OPEN', ?, ?, ?, NULL, NULL, NULL, ?)`,
        )
        .run(
          reservation.id,
          reservation.ownerId,
          reservation.actionKey,
          reservation.kind,
          reservation.estimatedCost,
          JSON.stringify(reservation.fundingSlices),
          reservation.createdAt,
          reservation.expiresAt,
          frozenMetadata ? JSON.stringify(frozenMetadata) : null,
        );
    });

    this.reservationsById.set(reservationId, reservation);
    this.reservationIdByOwnerAction.set(
      this.ownerActionKey(input.ownerId, input.actionKey),
      reservationId,
    );

    return Object.freeze({
      reservation,
      replayed: false,
      availableBalance: this.ledger.getWalletBreakdown(input.ownerId).total,
    });
  }

  /**
   * Look up a reservation by either `reservationId` or `(ownerId, actionKey)`.
   */
  getReservation(
    ref: { reservationId: string } | { ownerId: string; actionKey: string },
  ): UsageReservation | undefined {
    if ('reservationId' in ref) {
      return this.reservationsById.get(ref.reservationId);
    }
    const id = this.reservationIdByOwnerAction.get(this.ownerActionKey(ref.ownerId, ref.actionKey));
    return id ? this.reservationsById.get(id) : undefined;
  }

  /**
   * Step 2a: Settle an OPEN reservation against measured `actualCost`.
   *
   * - Idempotent: settling an already-SETTLED reservation returns it unchanged.
   * - Automatically refunds `estimatedCost - actualCost` back to the user's
   *   original funding buckets (overage first, then PURCHASED -> MONTHLY -> DAILY).
   * - If the reservation has expired, releases the hold back to the user and
   *   fails closed with `409 RESERVATION_EXPIRED`.
   */
  settle(
    ref: { reservationId: string } | { ownerId: string; actionKey: string },
    actualCost: number,
  ): SettleResult {
    if (!isNonNegativeInteger(actualCost)) {
      throw createPayError(
        'actualCost must be a non-negative whole integer',
        400,
        'INVALID_AMOUNT',
      );
    }

    const current = this.getReservation(ref);
    if (!current) {
      throw createPayError('Reservation not found', 404, 'RESERVATION_NOT_FOUND');
    }

    // Idempotent settlement replay.
    if (current.status === 'SETTLED') {
      return Object.freeze({
        reservation: current,
        replayed: true,
        chargedCredits: current.actualCost ?? 0,
        refundedCredits: current.refundedCredits ?? 0,
      });
    }

    if (current.status === 'RELEASED' || current.status === 'EXPIRED') {
      throw createPayError(
        `Cannot settle reservation '${current.id}' with status '${current.status}'`,
        409,
        current.status === 'EXPIRED' ? 'RESERVATION_EXPIRED' : 'RESERVATION_NOT_OPEN',
      );
    }

    // Fail closed if reservation expired before settlement; auto-release funds.
    if (this.now().getTime() > new Date(current.expiresAt).getTime()) {
      this.releaseInternal(current, 'EXPIRED', 'reservation_expired');
      throw createPayError(
        `Reservation '${current.id}' expired at ${current.expiresAt} and was released`,
        409,
        'RESERVATION_EXPIRED',
      );
    }

    let refundedCredits = 0;
    const legs: TransactionLeg[] = [];

    if (current.estimatedCost > 0 || actualCost > 0) {
      if (actualCost <= current.estimatedCost) {
        // Consume actualCost from hold -> treasury, refund remainder -> source slices.
        if (current.estimatedCost > 0) {
          legs.push({
            account: { type: 'RESERVATION_HOLD', ownerId: current.ownerId, bucket: 'PURCHASED' },
            signedAmount: -current.estimatedCost,
            reason: `Settle hold for ${current.actionKey}`,
          });
        }
        if (actualCost > 0) {
          legs.push({
            account: {
              type: 'PLATFORM_TREASURY',
              ownerId: this.treasuryOwnerId,
              bucket: 'PURCHASED',
            },
            signedAmount: actualCost,
            reason: `Settled usage charge for ${current.kind} (${current.actionKey})`,
          });
        }

        refundedCredits = current.estimatedCost - actualCost;
        if (refundedCredits > 0) {
          const refundLegs = this.buildRefundLegs(
            current.ownerId,
            current.fundingSlices,
            refundedCredits,
            `Remainder refund for ${current.actionKey}`,
          );
          legs.push(...refundLegs);
        }
      } else {
        // actualCost > estimatedCost: consume full hold + debit delta from wallet/overage.
        const extraNeeded = actualCost - current.estimatedCost;
        const breakdown = this.ledger.getWalletBreakdown(current.ownerId);
        const walletExtra = Math.min(breakdown.total, extraNeeded);
        const overageExtra = extraNeeded - walletExtra;

        if (overageExtra > 0) {
          const policy = this.getOveragePolicy(current.ownerId);
          if (!policy.enabled) {
            throw createPayError(
              `Settlement exceeds reservation by ${extraNeeded} credits (available: ${breakdown.total}, overage disabled)`,
              402,
              'OUT_OF_CREDITS',
            );
          }
          const utcMonth = formatUtcMonth(this.now());
          const usedThisMonth = this.ledger.getMonthlyOverageUsed(current.ownerId, utcMonth);
          if (usedThisMonth + overageExtra > policy.monthlyLimitCredits) {
            throw createPayError(
              `Overage monthly limit exceeded during settlement`,
              402,
              'OVERAGE_LIMIT_EXCEEDED',
            );
          }
        }

        if (current.estimatedCost > 0) {
          legs.push({
            account: { type: 'RESERVATION_HOLD', ownerId: current.ownerId, bucket: 'PURCHASED' },
            signedAmount: -current.estimatedCost,
            reason: `Settle hold for ${current.actionKey}`,
          });
        }

        if (walletExtra > 0) {
          const plan = this.ledger.planWalletDebit(current.ownerId, walletExtra, CONSUMPTION_ORDER);
          for (const slice of plan) {
            legs.push({
              account: { type: 'USER_WALLET', ownerId: current.ownerId, bucket: slice.bucket },
              signedAmount: -slice.amount,
              reason: `Settlement over-estimate delta for ${current.actionKey}`,
            });
          }
        }

        if (overageExtra > 0) {
          legs.push({
            account: {
              type: 'EXTERNAL_RAIL',
              ownerId: `overage:${current.ownerId}`,
              bucket: 'PURCHASED',
            },
            signedAmount: -overageExtra,
            reason: `Settlement overage delta for ${current.actionKey}`,
          });
        }

        legs.push({
          account: {
            type: 'PLATFORM_TREASURY',
            ownerId: this.treasuryOwnerId,
            bucket: 'PURCHASED',
          },
          signedAmount: actualCost,
          reason: `Settled usage charge for ${current.kind} (${current.actionKey})`,
        });
      }
    }

    const settledAt = this.now().toISOString();

    runInSqliteTransaction(this.db, () => {
      if (legs.length >= 2) {
        this.ledger.postTransaction({
          idempotencyKey: `settle:${current.ownerId}:${current.actionKey}`,
          kind: 'usage_settle',
          legs,
          metadata: {
            reservationId: current.id,
            actionKey: current.actionKey,
            estimatedCost: current.estimatedCost,
            actualCost,
            refundedCredits,
          },
        });
      }

      this.db
        .prepare(
          `UPDATE quant_usage_reservations
              SET status = 'SETTLED',
                  actual_cost = ?,
                  refunded_credits = ?,
                  settled_at = ?
            WHERE id = ?`,
        )
        .run(actualCost, refundedCredits, settledAt, current.id);
    });

    const updated: UsageReservation = Object.freeze({
      ...current,
      status: 'SETTLED',
      actualCost,
      refundedCredits,
      settledAt,
    });
    this.reservationsById.set(current.id, updated);

    this.onSettled?.({
      reservationId: updated.id,
      ownerId: updated.ownerId,
      actionKey: updated.actionKey,
      kind: updated.kind,
      actualCost,
      estimatedCost: updated.estimatedCost,
      settledAt,
    });

    return Object.freeze({
      reservation: updated,
      replayed: false,
      chargedCredits: actualCost,
      refundedCredits,
    });
  }

  /**
   * Step 2b: Release an OPEN reservation (e.g. upstream action failed or was
   * canceled), returning 100% of held credits back to their original buckets.
   */
  release(
    ref: { reservationId: string } | { ownerId: string; actionKey: string },
    reason = 'caller_released',
  ): ReleaseResult {
    const current = this.getReservation(ref);
    if (!current) {
      throw createPayError('Reservation not found', 404, 'RESERVATION_NOT_FOUND');
    }
    if (current.status === 'SETTLED') {
      throw createPayError(
        `Reservation '${current.id}' is already settled and cannot be released`,
        409,
        'RESERVATION_ALREADY_SETTLED',
      );
    }
    if (current.status === 'RELEASED' || current.status === 'EXPIRED') {
      return Object.freeze({
        reservation: current,
        replayed: true,
        releasedCredits: 0,
      });
    }

    const updated = this.releaseInternal(current, 'RELEASED', reason);
    return Object.freeze({
      reservation: updated,
      replayed: false,
      releasedCredits: current.estimatedCost,
    });
  }

  /**
   * Sweep all open reservations whose `expiresAt < now()` and return their held
   * funds to owners atomically. Returns the expired reservations.
   */
  expireStaleReservations(): readonly UsageReservation[] {
    const nowMs = this.now().getTime();
    const expired: UsageReservation[] = [];
    for (const reservation of this.reservationsById.values()) {
      if (reservation.status !== 'OPEN') continue;
      if (nowMs > new Date(reservation.expiresAt).getTime()) {
        expired.push(this.releaseInternal(reservation, 'EXPIRED', 'ttl_expired'));
      }
    }
    return Object.freeze(expired);
  }

  private expireStaleReservationsForOwner(ownerId: string): void {
    const nowMs = this.now().getTime();
    for (const reservation of this.reservationsById.values()) {
      if (reservation.ownerId !== ownerId || reservation.status !== 'OPEN') continue;
      if (nowMs > new Date(reservation.expiresAt).getTime()) {
        this.releaseInternal(reservation, 'EXPIRED', 'ttl_expired');
      }
    }
  }

  private releaseInternal(
    current: UsageReservation,
    targetStatus: 'RELEASED' | 'EXPIRED',
    reason: string,
  ): UsageReservation {
    const releasedAt = this.now().toISOString();

    runInSqliteTransaction(this.db, () => {
      if (current.estimatedCost > 0) {
        const legs: TransactionLeg[] = [
          {
            account: { type: 'RESERVATION_HOLD', ownerId: current.ownerId, bucket: 'PURCHASED' },
            signedAmount: -current.estimatedCost,
            reason: `Release hold (${reason}) for ${current.actionKey}`,
          },
          ...this.buildRefundLegs(
            current.ownerId,
            current.fundingSlices,
            current.estimatedCost,
            `Refund released hold (${reason}) for ${current.actionKey}`,
          ),
        ];

        this.ledger.postTransaction({
          idempotencyKey: `release:${current.ownerId}:${current.actionKey}`,
          kind: targetStatus === 'EXPIRED' ? 'usage_expire' : 'usage_release',
          legs,
          metadata: {
            reservationId: current.id,
            actionKey: current.actionKey,
            reason,
          },
        });
      }

      this.db
        .prepare(
          `UPDATE quant_usage_reservations
              SET status = ?,
                  refunded_credits = ?,
                  released_at = ?,
                  release_reason = ?
            WHERE id = ?`,
        )
        .run(targetStatus, current.estimatedCost, releasedAt, reason, current.id);
    });

    const updated: UsageReservation = Object.freeze({
      ...current,
      status: targetStatus,
      refundedCredits: current.estimatedCost,
      releasedAt,
      releaseReason: reason,
    });
    this.reservationsById.set(current.id, updated);
    return updated;
  }

  /**
   * Refund `refundAmount` in LIFO order of funding slices:
   *   OVERAGE first (eliminates post-paid liability first),
   *   then PURCHASED -> MONTHLY -> DAILY (preserves permanent user credits!).
   */
  private buildRefundLegs(
    ownerId: string,
    fundingSlices: readonly FundingSlice[],
    refundAmount: number,
    reason: string,
  ): TransactionLeg[] {
    const legs: TransactionLeg[] = [];
    let remaining = refundAmount;

    // Reverse order of consumption: OVERAGE, PURCHASED, MONTHLY, DAILY.
    const reversed = [...fundingSlices].reverse();
    for (const slice of reversed) {
      if (remaining <= 0) break;
      const refundHere = Math.min(slice.amount, remaining);
      if (refundHere <= 0) continue;

      if (slice.source === 'OVERAGE') {
        legs.push({
          account: {
            type: 'EXTERNAL_RAIL',
            ownerId: `overage:${ownerId}`,
            bucket: 'PURCHASED',
          },
          signedAmount: refundHere,
          reason,
        });
      } else {
        legs.push({
          account: { type: 'USER_WALLET', ownerId, bucket: slice.source },
          signedAmount: refundHere,
          reason,
        });
      }
      remaining -= refundHere;
    }

    return legs;
  }
}
