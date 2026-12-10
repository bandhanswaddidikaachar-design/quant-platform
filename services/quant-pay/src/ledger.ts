// ============================================================================
// QuantPay — Append-Only Double-Entry Financial Ledger (QuantLedger)
// ============================================================================
//
// INVARIANTS (Battle-Tested Fail-Closed Financial Guarantees):
//   1. APPEND-ONLY & IMMUTABLE: Entries are frozen at write time and appended
//      to an immutable log backed by Node 24 `node:sqlite` WAL storage.
//      There are NO update or delete operations.
//   2. DERIVED BALANCES ONLY: Every balance query computes SUM(signedAmount)
//      directly from immutable ledger entries — NEVER from mutable counters.
//   3. DOUBLE-ENTRY ZERO-SUM: Every atomic transaction's postings sum to
//      EXACTLY 0, so global ledger conservation SUM(all entries) === 0 always.
//   4. NON-NEGATIVE LIABILITY ACCOUNTS: USER_WALLET, RESERVATION_HOLD,
//      CREATOR_EARNINGS, and PLATFORM_TREASURY (and every credit bucket on
//      them) are strictly >= 0 at all times. Only EXTERNAL_RAIL (the contra
//      issuance/settlement rail) may go negative.
//   5. STRICT IDEMPOTENCY: Every transaction is keyed by a non-empty
//      idempotencyKey (persisted across restarts). Replaying the same
//      idempotencyKey returns the original transaction with `replayed: true`
//      and appends ZERO entries.

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createPayError } from './errors.js';

export type LedgerAccountType =
  | 'USER_WALLET'
  | 'RESERVATION_HOLD'
  | 'CREATOR_EARNINGS'
  | 'PLATFORM_TREASURY'
  | 'EXTERNAL_RAIL';

export type CreditBucket = 'DAILY' | 'MONTHLY' | 'PURCHASED';

export const CONSUMPTION_ORDER: readonly CreditBucket[] = Object.freeze([
  'DAILY',
  'MONTHLY',
  'PURCHASED',
]);

export const VALID_ACCOUNT_TYPES: ReadonlySet<LedgerAccountType> = new Set([
  'USER_WALLET',
  'RESERVATION_HOLD',
  'CREATOR_EARNINGS',
  'PLATFORM_TREASURY',
  'EXTERNAL_RAIL',
]);

export const VALID_BUCKETS: ReadonlySet<CreditBucket> = new Set([
  'DAILY',
  'MONTHLY',
  'PURCHASED',
]);

export interface AccountRef {
  readonly type: LedgerAccountType;
  readonly ownerId: string;
  readonly bucket?: CreditBucket;
}

export interface TransactionLeg {
  readonly account: AccountRef;
  /** Signed integer credit delta (+credits inflow, -credits outflow). */
  readonly signedAmount: number;
  readonly reason?: string;
}

export interface LedgerEntry {
  readonly id: string;
  readonly sequence: number;
  readonly transactionId: string;
  readonly idempotencyKey: string;
  readonly accountId: string;
  readonly accountType: LedgerAccountType;
  readonly ownerId: string;
  readonly bucket: CreditBucket;
  /** 'CREDIT' when signedAmount > 0, 'DEBIT' when signedAmount < 0. */
  readonly direction: 'CREDIT' | 'DEBIT';
  /** Positive magnitude of the movement (whole credits > 0). */
  readonly amount: number;
  /** Signed whole-credit delta (+amount or -amount). */
  readonly signedAmount: number;
  readonly kind: string;
  readonly reason?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface LedgerTransaction {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly kind: string;
  readonly entries: readonly LedgerEntry[];
  readonly createdAt: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly replayed: boolean;
}

export interface PostTransactionInput {
  readonly idempotencyKey: string;
  readonly kind: string;
  readonly legs: readonly TransactionLeg[];
  readonly metadata?: Record<string, unknown>;
}

export interface TransferInput {
  readonly idempotencyKey: string;
  readonly from: AccountRef;
  readonly to: AccountRef;
  readonly amount: number;
  readonly kind?: string;
  readonly reason?: string;
  readonly metadata?: Record<string, unknown>;
}

export interface WalletBreakdown {
  readonly ownerId: string;
  readonly daily: number;
  readonly monthly: number;
  readonly purchased: number;
  readonly total: number;
  readonly held: number;
  readonly earned: number;
}

export interface LedgerEntryFilter {
  readonly accountType?: LedgerAccountType;
  readonly ownerId?: string;
  readonly bucket?: CreditBucket;
  readonly kind?: string;
  readonly idempotencyKey?: string;
}

export interface LedgerInvariantsReport {
  readonly valid: boolean;
  readonly entryCount: number;
  readonly transactionCount: number;
  readonly globalSum: number;
  readonly violations: readonly string[];
}

export interface QuantLedgerOptions {
  readonly generateId?: () => string;
  readonly now?: () => Date;
  /**
   * Path to durable SQLite WAL database file (or ':memory:').
   * Defaults to process.env.QUANT_PAY_SQLITE_PATH or ':memory:'.
   */
  readonly sqlitePath?: string;
  /** Optional shared Node 24 DatabaseSync instance. */
  readonly db?: DatabaseSync;
}

interface SqliteTxRow {
  id: string;
  idempotency_key: string;
  kind: string;
  metadata_json: string | null;
  created_at: string;
}

interface SqliteEntryRow {
  sequence: number;
  id: string;
  transaction_id: string;
  idempotency_key: string;
  account_id: string;
  account_type: LedgerAccountType;
  owner_id: string;
  bucket: CreditBucket;
  direction: 'CREDIT' | 'DEBIT';
  amount: number;
  signed_amount: number;
  kind: string;
  reason: string | null;
  metadata_json: string | null;
  created_at: string;
}

export function formatAccountId(accountType: LedgerAccountType, ownerId: string): string {
  return `${accountType}:${ownerId}`;
}

function formatBucketKey(
  accountType: LedgerAccountType,
  ownerId: string,
  bucket: CreditBucket,
): string {
  return `${accountType}:${ownerId}:${bucket}`;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isNonZeroInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value !== 0;
}

function allowsNegativeBalance(accountType: LedgerAccountType): boolean {
  return accountType === 'EXTERNAL_RAIL';
}

export function openQuantPayDatabase(sqlitePath: string): DatabaseSync {
  const isMemory = sqlitePath === ':memory:' || sqlitePath.startsWith('file::memory:');
  if (!isMemory) {
    mkdirSync(path.dirname(path.resolve(sqlitePath)), { recursive: true });
  }
  const db = new DatabaseSync(sqlitePath, { timeout: 5000 });
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  return db;
}

let savepointSeq = 0;

export function runInSqliteTransaction<T>(db: DatabaseSync, fn: () => T): T {
  if (!db.isTransaction) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  const sp = `quant_sp_${++savepointSeq}`;
  db.exec(`SAVEPOINT ${sp}`);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      db.exec(`RELEASE SAVEPOINT ${sp}`);
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

function parseFrozenMetadata(
  raw: string | null,
): Readonly<Record<string, unknown>> | undefined {
  if (raw === null) return undefined;
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  return Object.freeze(parsed);
}

export class QuantLedger {
  private readonly entries: LedgerEntry[] = [];
  private readonly transactionsByIdempotencyKey = new Map<string, LedgerTransaction>();
  private readonly generateId: () => string;
  private readonly now: () => Date;
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private closed = false;
  private nextSequence = 1;

  constructor(options: QuantLedgerOptions = {}) {
    this.generateId = options.generateId ?? (() => randomUUID());
    this.now = options.now ?? (() => new Date());

    if (options.db) {
      this.db = options.db;
      this.ownsDb = false;
    } else {
      const dbPath = options.sqlitePath ?? process.env.QUANT_PAY_SQLITE_PATH ?? ':memory:';
      this.db = openQuantPayDatabase(dbPath);
      this.ownsDb = true;
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS quant_ledger_transactions (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS quant_ledger_entries (
        sequence INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        transaction_id TEXT NOT NULL REFERENCES quant_ledger_transactions(id),
        idempotency_key TEXT NOT NULL,
        account_id TEXT NOT NULL,
        account_type TEXT NOT NULL CHECK (account_type IN (
          'USER_WALLET', 'RESERVATION_HOLD', 'CREATOR_EARNINGS', 'PLATFORM_TREASURY', 'EXTERNAL_RAIL'
        )),
        owner_id TEXT NOT NULL,
        bucket TEXT NOT NULL CHECK (bucket IN ('DAILY', 'MONTHLY', 'PURCHASED')),
        direction TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
        amount INTEGER NOT NULL CHECK (amount > 0),
        signed_amount INTEGER NOT NULL CHECK (signed_amount <> 0),
        kind TEXT NOT NULL,
        reason TEXT,
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_quant_ledger_entries_account
        ON quant_ledger_entries(account_type, owner_id, bucket);
      CREATE INDEX IF NOT EXISTS idx_quant_ledger_entries_tx
        ON quant_ledger_entries(transaction_id);
      CREATE INDEX IF NOT EXISTS idx_quant_ledger_entries_idem
        ON quant_ledger_entries(idempotency_key);
    `);

    this.hydrateFromDatabase();
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.ownsDb) {
      this.db.close();
    }
  }

  private hydrateFromDatabase(): void {
    const txRows = this.db
      .prepare(
        'SELECT id, idempotency_key, kind, metadata_json, created_at FROM quant_ledger_transactions ORDER BY rowid ASC',
      )
      .all() as unknown as SqliteTxRow[];

    const entryRows = this.db
      .prepare(
        `SELECT sequence, id, transaction_id, idempotency_key, account_id, account_type,
                owner_id, bucket, direction, amount, signed_amount, kind, reason,
                metadata_json, created_at
           FROM quant_ledger_entries
          ORDER BY sequence ASC`,
      )
      .all() as unknown as SqliteEntryRow[];

    const entriesByTxId = new Map<string, LedgerEntry[]>();
    let maxSeq = 0;

    for (const row of entryRows) {
      const entry: LedgerEntry = Object.freeze({
        id: row.id,
        sequence: row.sequence,
        transactionId: row.transaction_id,
        idempotencyKey: row.idempotency_key,
        accountId: row.account_id,
        accountType: row.account_type,
        ownerId: row.owner_id,
        bucket: row.bucket,
        direction: row.direction,
        amount: row.amount,
        signedAmount: row.signed_amount,
        kind: row.kind,
        ...(row.reason !== null ? { reason: row.reason } : {}),
        ...(row.metadata_json !== null ? { metadata: parseFrozenMetadata(row.metadata_json) } : {}),
        createdAt: row.created_at,
      });

      this.entries.push(entry);
      if (row.sequence > maxSeq) maxSeq = row.sequence;

      const list = entriesByTxId.get(row.transaction_id);
      if (list) {
        list.push(entry);
      } else {
        entriesByTxId.set(row.transaction_id, [entry]);
      }
    }

    for (const txRow of txRows) {
      const txEntries = entriesByTxId.get(txRow.id) ?? [];
      const tx: LedgerTransaction = Object.freeze({
        id: txRow.id,
        idempotencyKey: txRow.idempotency_key,
        kind: txRow.kind,
        entries: Object.freeze(txEntries),
        createdAt: txRow.created_at,
        ...(txRow.metadata_json !== null
          ? { metadata: parseFrozenMetadata(txRow.metadata_json) }
          : {}),
        replayed: false,
      });
      this.transactionsByIdempotencyKey.set(txRow.idempotency_key, tx);
    }

    this.nextSequence = maxSeq + 1;
  }

  /**
   * Compute the authoritative balance for an account directly from the
   * immutable append-only ledger log (NEVER a mutable counter).
   */
  getBalance(
    accountType: LedgerAccountType,
    ownerId: string,
    bucket?: CreditBucket,
  ): number {
    if (!VALID_ACCOUNT_TYPES.has(accountType)) {
      throw createPayError(`Invalid account type '${String(accountType)}'`, 400, 'INVALID_ACCOUNT');
    }
    if (!isNonEmptyString(ownerId)) {
      throw createPayError('ownerId is required', 400, 'INVALID_ACCOUNT');
    }
    if (bucket !== undefined && !VALID_BUCKETS.has(bucket)) {
      throw createPayError(`Invalid credit bucket '${String(bucket)}'`, 400, 'INVALID_BUCKET');
    }

    let sum = 0;
    for (const entry of this.entries) {
      if (entry.accountType !== accountType || entry.ownerId !== ownerId) continue;
      if (bucket !== undefined && entry.bucket !== bucket) continue;
      sum += entry.signedAmount;
    }

    if (!allowsNegativeBalance(accountType) && sum < 0) {
      throw createPayError(
        `Ledger invariant violated: ${accountType}:${ownerId} balance is ${sum} < 0`,
        500,
        'BALANCE_INVARIANT_VIOLATED',
      );
    }
    return sum;
  }

  /**
   * Compute full derived wallet & earnings breakdown for `ownerId` strictly
   * from the immutable append-only ledger.
   */
  getWalletBreakdown(ownerId: string): WalletBreakdown {
    if (!isNonEmptyString(ownerId)) {
      throw createPayError('ownerId is required', 400, 'INVALID_ACCOUNT');
    }

    let daily = 0;
    let monthly = 0;
    let purchased = 0;
    let held = 0;
    let earned = 0;

    for (const entry of this.entries) {
      if (entry.ownerId !== ownerId) continue;
      if (entry.accountType === 'USER_WALLET') {
        switch (entry.bucket) {
          case 'DAILY':
            daily += entry.signedAmount;
            break;
          case 'MONTHLY':
            monthly += entry.signedAmount;
            break;
          case 'PURCHASED':
            purchased += entry.signedAmount;
            break;
        }
      } else if (entry.accountType === 'RESERVATION_HOLD') {
        held += entry.signedAmount;
      } else if (entry.accountType === 'CREATOR_EARNINGS') {
        earned += entry.signedAmount;
      }
    }

    const total = daily + monthly + purchased;
    if (daily < 0 || monthly < 0 || purchased < 0 || total < 0 || held < 0 || earned < 0) {
      throw createPayError(
        `Wallet invariant violated for '${ownerId}'`,
        500,
        'BALANCE_INVARIANT_VIOLATED',
      );
    }

    return Object.freeze({
      ownerId,
      daily,
      monthly,
      purchased,
      total,
      held,
      earned,
    });
  }

  /**
   * Plan a debit of `amount` whole credits from `USER_WALLET:{ownerId}` in the
   * specified bucket consumption order (default: DAILY -> MONTHLY -> PURCHASED).
   * Returns exact per-bucket debit amounts or throws 402 OUT_OF_CREDITS.
   */
  planWalletDebit(
    ownerId: string,
    amount: number,
    consumptionOrder: readonly CreditBucket[] = CONSUMPTION_ORDER,
  ): Array<{ bucket: CreditBucket; amount: number }> {
    if (!isPositiveInteger(amount)) {
      throw createPayError('amount must be a positive whole integer', 400, 'INVALID_AMOUNT');
    }

    const breakdown = this.getWalletBreakdown(ownerId);
    const available: Record<CreditBucket, number> = {
      DAILY: breakdown.daily,
      MONTHLY: breakdown.monthly,
      PURCHASED: breakdown.purchased,
    };

    const eligible = consumptionOrder.reduce((acc, bucket) => acc + available[bucket], 0);
    if (eligible < amount) {
      throw createPayError(
        `Insufficient credits for '${ownerId}': needs ${amount}, available ${eligible}`,
        402,
        'OUT_OF_CREDITS',
        { ownerId, needed: amount, available: eligible },
      );
    }

    const plan: Array<{ bucket: CreditBucket; amount: number }> = [];
    let remaining = amount;
    for (const bucket of consumptionOrder) {
      if (remaining <= 0) break;
      const take = Math.min(available[bucket], remaining);
      if (take > 0) {
        plan.push({ bucket, amount: take });
        remaining -= take;
      }
    }

    return plan;
  }

  /**
   * Atomically transfer `amount` whole credits from `from` to `to` with a
   * strict idempotency key. Replaying the same `idempotencyKey` returns the
   * original transaction (`replayed: true`) with ZERO new entries appended.
   */
  transfer(input: TransferInput): LedgerTransaction {
    if (!isPositiveInteger(input?.amount)) {
      throw createPayError(
        'transfer amount must be a positive whole integer',
        400,
        'INVALID_AMOUNT',
      );
    }
    if (!input.from || !input.to) {
      throw createPayError('from and to accounts are required', 400, 'INVALID_ACCOUNT');
    }

    return this.postTransaction({
      idempotencyKey: input.idempotencyKey,
      kind: input.kind ?? 'transfer',
      metadata: input.metadata,
      legs: [
        { account: input.from, signedAmount: -input.amount, reason: input.reason },
        { account: input.to, signedAmount: input.amount, reason: input.reason },
      ],
    });
  }

  /**
   * Atomically post a balanced multi-leg double-entry transaction.
   *
   * All invariants (idempotency, positive integer legs, zero-sum conservation,
   * and non-negative post-commit balances for every non-contra account/bucket)
   * are verified BEFORE any entry is committed to SQLite and the immutable log.
   */
  postTransaction(input: PostTransactionInput): LedgerTransaction {
    if (!isNonEmptyString(input?.idempotencyKey)) {
      throw createPayError('idempotencyKey is required', 400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    if (!isNonEmptyString(input.kind)) {
      throw createPayError('transaction kind is required', 400, 'INVALID_REQUEST');
    }

    // STRICT IDEMPOTENCY: replay returns original transaction without appending.
    const existing = this.transactionsByIdempotencyKey.get(input.idempotencyKey);
    if (existing !== undefined) {
      return Object.freeze({
        ...existing,
        replayed: true,
      });
    }

    if (!Array.isArray(input.legs) || input.legs.length < 2) {
      throw createPayError(
        'Double-entry transaction requires at least 2 legs',
        400,
        'UNBALANCED_TRANSACTION',
      );
    }

    // 1. Validate every leg and verify double-entry zero-sum conservation.
    let netSum = 0;
    const stagedBucketDeltas = new Map<
      string,
      { accountType: LedgerAccountType; ownerId: string; bucket: CreditBucket; delta: number }
    >();

    for (const leg of input.legs) {
      if (!leg?.account || !VALID_ACCOUNT_TYPES.has(leg.account.type)) {
        throw createPayError(
          `Invalid account type '${String(leg?.account?.type)}'`,
          400,
          'INVALID_ACCOUNT',
        );
      }
      if (!isNonEmptyString(leg.account.ownerId)) {
        throw createPayError('leg.account.ownerId is required', 400, 'INVALID_ACCOUNT');
      }
      const bucket: CreditBucket = leg.account.bucket ?? 'PURCHASED';
      if (!VALID_BUCKETS.has(bucket)) {
        throw createPayError(`Invalid credit bucket '${String(bucket)}'`, 400, 'INVALID_BUCKET');
      }
      if (!isNonZeroInteger(leg.signedAmount)) {
        throw createPayError(
          'Each leg signedAmount must be a non-zero whole integer',
          400,
          'INVALID_AMOUNT',
        );
      }

      netSum += leg.signedAmount;

      const key = formatBucketKey(leg.account.type, leg.account.ownerId, bucket);
      const prev = stagedBucketDeltas.get(key);
      if (prev) {
        prev.delta += leg.signedAmount;
      } else {
        stagedBucketDeltas.set(key, {
          accountType: leg.account.type,
          ownerId: leg.account.ownerId,
          bucket,
          delta: leg.signedAmount,
        });
      }
    }

    if (netSum !== 0) {
      throw createPayError(
        `Double-entry transaction is unbalanced: sum of legs = ${netSum} (must be 0)`,
        400,
        'UNBALANCED_TRANSACTION',
        { netSum },
      );
    }

    // 2. Fail-closed non-negative balance validation BEFORE appending anything.
    for (const staged of stagedBucketDeltas.values()) {
      if (allowsNegativeBalance(staged.accountType)) continue;
      if (staged.delta >= 0) continue;

      const currentBucketBalance = this.getBalance(
        staged.accountType,
        staged.ownerId,
        staged.bucket,
      );
      if (currentBucketBalance + staged.delta < 0) {
        throw createPayError(
          `Insufficient credits in ${staged.accountType}:${staged.ownerId} (${staged.bucket}): ` +
            `needs ${Math.abs(staged.delta)}, available ${currentBucketBalance}`,
          402,
          'OUT_OF_CREDITS',
          {
            accountType: staged.accountType,
            ownerId: staged.ownerId,
            bucket: staged.bucket,
            needed: Math.abs(staged.delta),
            available: currentBucketBalance,
          },
        );
      }
    }

    // 3. Stage frozen entries and persist atomically to SQLite WAL before updating in-memory log.
    const transactionId = this.generateId();
    const createdAt = this.now().toISOString();
    const frozenMetadata = input.metadata ? Object.freeze({ ...input.metadata }) : undefined;
    const metadataJson = frozenMetadata ? JSON.stringify(frozenMetadata) : null;

    let seq = this.nextSequence;
    const committedEntries: LedgerEntry[] = [];
    for (const leg of input.legs) {
      const bucket: CreditBucket = leg.account.bucket ?? 'PURCHASED';
      const entry: LedgerEntry = Object.freeze({
        id: this.generateId(),
        sequence: seq++,
        transactionId,
        idempotencyKey: input.idempotencyKey,
        accountId: formatAccountId(leg.account.type, leg.account.ownerId),
        accountType: leg.account.type,
        ownerId: leg.account.ownerId,
        bucket,
        direction: leg.signedAmount > 0 ? 'CREDIT' : 'DEBIT',
        amount: Math.abs(leg.signedAmount),
        signedAmount: leg.signedAmount,
        kind: input.kind,
        ...(leg.reason !== undefined ? { reason: leg.reason } : {}),
        ...(frozenMetadata !== undefined ? { metadata: frozenMetadata } : {}),
        createdAt,
      });
      committedEntries.push(entry);
    }

    runInSqliteTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO quant_ledger_transactions (id, idempotency_key, kind, metadata_json, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(transactionId, input.idempotencyKey, input.kind, metadataJson, createdAt);

      const insertEntry = this.db.prepare(
        `INSERT INTO quant_ledger_entries (
          sequence, id, transaction_id, idempotency_key, account_id, account_type,
          owner_id, bucket, direction, amount, signed_amount, kind, reason,
          metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const entry of committedEntries) {
        insertEntry.run(
          entry.sequence,
          entry.id,
          entry.transactionId,
          entry.idempotencyKey,
          entry.accountId,
          entry.accountType,
          entry.ownerId,
          entry.bucket,
          entry.direction,
          entry.amount,
          entry.signedAmount,
          entry.kind,
          entry.reason ?? null,
          metadataJson,
          entry.createdAt,
        );
      }
    });

    for (const entry of committedEntries) {
      this.entries.push(entry);
    }
    this.nextSequence = seq;

    const tx: LedgerTransaction = Object.freeze({
      id: transactionId,
      idempotencyKey: input.idempotencyKey,
      kind: input.kind,
      entries: Object.freeze(committedEntries),
      createdAt,
      ...(frozenMetadata !== undefined ? { metadata: frozenMetadata } : {}),
      replayed: false,
    });

    this.transactionsByIdempotencyKey.set(input.idempotencyKey, tx);
    return tx;
  }

  getTransaction(idempotencyKey: string): LedgerTransaction | undefined {
    return this.transactionsByIdempotencyKey.get(idempotencyKey);
  }

  getEntryCount(): number {
    return this.entries.length;
  }

  listEntries(filter: LedgerEntryFilter = {}): readonly LedgerEntry[] {
    const out: LedgerEntry[] = [];
    for (const entry of this.entries) {
      if (filter.accountType !== undefined && entry.accountType !== filter.accountType) continue;
      if (filter.ownerId !== undefined && entry.ownerId !== filter.ownerId) continue;
      if (filter.bucket !== undefined && entry.bucket !== filter.bucket) continue;
      if (filter.kind !== undefined && entry.kind !== filter.kind) continue;
      if (filter.idempotencyKey !== undefined && entry.idempotencyKey !== filter.idempotencyKey) {
        continue;
      }
      out.push(entry);
    }
    return Object.freeze(out);
  }

  /**
   * Compute total overage credits funded from `EXTERNAL_RAIL:overage:{ownerId}`
   * during a UTC month (`YYYY-MM`), purely from immutable ledger entries.
   */
  getMonthlyOverageUsed(ownerId: string, utcMonth: string): number {
    const railOwnerId = `overage:${ownerId}`;
    let netOutflowFromRail = 0;
    for (const entry of this.entries) {
      if (entry.accountType !== 'EXTERNAL_RAIL' || entry.ownerId !== railOwnerId) continue;
      if (!entry.createdAt.startsWith(utcMonth)) continue;
      // Outflow from EXTERNAL_RAIL is negative signedAmount; refunds back are positive.
      netOutflowFromRail += -entry.signedAmount;
    }
    return Math.max(0, netOutflowFromRail);
  }

  /**
   * Full audit verification over the entire append-only ledger log.
   */
  verifyInvariants(): LedgerInvariantsReport {
    const violations: string[] = [];
    let globalSum = 0;
    const perTxSum = new Map<string, number>();
    const perBucketBalance = new Map<string, { accountType: LedgerAccountType; balance: number }>();

    for (const entry of this.entries) {
      globalSum += entry.signedAmount;
      perTxSum.set(entry.transactionId, (perTxSum.get(entry.transactionId) ?? 0) + entry.signedAmount);

      const bKey = formatBucketKey(entry.accountType, entry.ownerId, entry.bucket);
      const existing = perBucketBalance.get(bKey);
      if (existing) {
        existing.balance += entry.signedAmount;
      } else {
        perBucketBalance.set(bKey, { accountType: entry.accountType, balance: entry.signedAmount });
      }
    }

    if (globalSum !== 0) {
      violations.push(`Global conservation violated: SUM(entries) = ${globalSum} !== 0`);
    }

    for (const [txId, sum] of perTxSum.entries()) {
      if (sum !== 0) {
        violations.push(`Transaction ${txId} unbalanced: sum = ${sum}`);
      }
    }

    for (const [bKey, state] of perBucketBalance.entries()) {
      if (!allowsNegativeBalance(state.accountType) && state.balance < 0) {
        violations.push(`Non-contra account bucket ${bKey} has negative balance ${state.balance}`);
      }
    }

    return Object.freeze({
      valid: violations.length === 0,
      entryCount: this.entries.length,
      transactionCount: this.transactionsByIdempotencyKey.size,
      globalSum,
      violations: Object.freeze(violations),
    });
  }
}
