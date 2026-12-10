// ============================================================================
// QuantRouter — AES-256-GCM Encrypted Credential Vault (CredentialVault)
// ============================================================================
//
// SECURITY GUARANTEES:
//   1. FAIL-CLOSED MASTER KEY: Missing QUANT_ROUTER_VAULT_KEY / masterKey
//      throws MISSING_MASTER_KEY immediately unless running in non-production
//      with explicit ALLOW_EPHEMERAL_DEV_VAULT=true (or allowEphemeral: true).
//   2. ENCRYPTED AT REST: Every BYO API key / OAuth token is encrypted with
//      AES-256-GCM using a fresh CSPRNG 12-byte IV per write + 16-byte auth tag.
//   3. CONTEXT-BOUND AAD: Additional Authenticated Data binds
//      `accountId:ownerId:provider` into the GCM tag, defeating ciphertext
//      transplantation across accounts or owners.
//   4. TAMPER REJECTION: Any bit flip in ciphertext, IV, authTag, or AAD fails
//      GCM verification cleanly with DECRYPTION_FAILED.
//   5. DURABLE SQLITE WAL BACKING: Persists encrypted envelopes in Node 24
//      `node:sqlite` WAL storage (zero external runtime deps per ADR-011).
//   6. ZERO SECRET LEAKAGE: Store & listing methods NEVER return plaintext
//      secrets or raw ciphertext — only redacted previews (`sk-...abcd`).

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRouterError } from './errors.js';

export type CredentialAuthType = 'api_key' | 'oauth_token';

export interface EncryptedEnvelope {
  readonly version: 1;
  readonly alg: 'aes-256-gcm';
  /** 12-byte random IV encoded as lowercase hex (24 chars). */
  readonly iv: string;
  /** 16-byte GCM authentication tag encoded as lowercase hex (32 chars). */
  readonly authTag: string;
  /** Encrypted secret bytes encoded as lowercase hex. */
  readonly ciphertext: string;
  /** Short SHA-256 fingerprint of the master key used to encrypt this envelope. */
  readonly keyFingerprint: string;
}

export interface StoreCredentialInput {
  readonly accountId: string;
  readonly ownerId: string;
  readonly provider: string;
  readonly secret: string;
  readonly authType?: CredentialAuthType;
  readonly label?: string;
}

export interface StoredCredentialMetadata {
  readonly accountId: string;
  readonly ownerId: string;
  readonly provider: string;
  readonly authType: CredentialAuthType;
  readonly label: string;
  /** Redacted non-recoverable preview (e.g. `sk-...9f2a` or `***`). */
  readonly redactedPreview: string;
  readonly keyFingerprint: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EncryptedVaultRecord {
  readonly meta: StoredCredentialMetadata;
  readonly envelope: EncryptedEnvelope;
}

export interface CredentialVaultOptions {
  /**
   * 32-byte Buffer, 64-character hex string, or passphrase string.
   * Defaults to process.env.QUANT_ROUTER_VAULT_KEY.
   * Fails closed with MISSING_MASTER_KEY when absent unless non-production
   * with `allowEphemeral: true` or `ALLOW_EPHEMERAL_DEV_VAULT=true`.
   */
  readonly masterKey?: Buffer | string;
  /**
   * Explicit opt-in for ephemeral in-memory dev/test key generation when no
   * masterKey is provided. Forbidden when NODE_ENV=production.
   */
  readonly allowEphemeral?: boolean;
  /**
   * Path to durable SQLite WAL database file (or ':memory:').
   * Defaults to process.env.QUANT_ROUTER_SQLITE_PATH or ':memory:'.
   */
  readonly sqlitePath?: string;
  /** Optional shared Node 24 DatabaseSync instance. */
  readonly db?: DatabaseSync;
  readonly now?: () => Date;
}

interface VaultRow {
  account_id: string;
  owner_id: string;
  provider: string;
  auth_type: string;
  label: string;
  redacted_preview: string;
  key_fingerprint: string;
  envelope_version: number;
  envelope_alg: string;
  iv_hex: string;
  auth_tag_hex: string;
  ciphertext_hex: string;
  created_at: string;
  updated_at: string;
}

const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const SCRYPT_SALT = Buffer.from('quant-router-aes256gcm-vault-v1', 'utf8');

function deriveMasterKey(input?: Buffer | string, allowEphemeral = false): Buffer {
  if (input === undefined) {
    const envKey = process.env.QUANT_ROUTER_VAULT_KEY;
    if (envKey && envKey.trim().length > 0) {
      return deriveMasterKey(envKey.trim(), false);
    }

    const isProduction = process.env.NODE_ENV === 'production';
    const envAllowsEphemeral = process.env.ALLOW_EPHEMERAL_DEV_VAULT === 'true';
    if (!isProduction && (allowEphemeral || envAllowsEphemeral)) {
      return randomBytes(32);
    }

    throw createRouterError(
      isProduction && (allowEphemeral || envAllowsEphemeral)
        ? 'Ephemeral vault key is forbidden when NODE_ENV=production; set QUANT_ROUTER_VAULT_KEY'
        : 'Missing QUANT_ROUTER_VAULT_KEY: CredentialVault requires an explicit masterKey (set QUANT_ROUTER_VAULT_KEY or ALLOW_EPHEMERAL_DEV_VAULT=true in non-production dev/test)',
      500,
      'MISSING_MASTER_KEY',
    );
  }

  if (Buffer.isBuffer(input)) {
    if (input.length !== 32) {
      throw createRouterError(
        `Master key Buffer must be exactly 32 bytes (received ${input.length})`,
        500,
        'INVALID_MASTER_KEY',
      );
    }
    return Buffer.from(input);
  }

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.length === 0) {
      throw createRouterError('Master key string cannot be empty', 500, 'INVALID_MASTER_KEY');
    }
    if (HEX_64_RE.test(trimmed)) {
      return Buffer.from(trimmed, 'hex');
    }
    return scryptSync(trimmed, SCRYPT_SALT, 32);
  }

  throw createRouterError('Unsupported master key format', 500, 'INVALID_MASTER_KEY');
}

function computeKeyFingerprint(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 12);
}

/**
 * Produce a safe, non-sensitive display preview of an API key or OAuth token.
 */
export function redactSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 10) {
    return '***';
  }
  const prefix = trimmed.slice(0, 3);
  const suffix = trimmed.slice(-4);
  return `${prefix}...${suffix}`;
}

function buildAad(accountId: string, ownerId: string, provider: string): Buffer {
  return Buffer.from(`quant-vault:v1:${accountId}:${ownerId}:${provider}`, 'utf8');
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function openVaultDatabase(sqlitePath: string): DatabaseSync {
  const isMemory = sqlitePath === ':memory:' || sqlitePath.startsWith('file::memory:');
  if (!isMemory) {
    mkdirSync(path.dirname(path.resolve(sqlitePath)), { recursive: true });
  }
  const db = new DatabaseSync(sqlitePath, { timeout: 5000 });
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
  }
  return db;
}

function rowToRecord(row: VaultRow): EncryptedVaultRecord {
  const meta: StoredCredentialMetadata = Object.freeze({
    accountId: row.account_id,
    ownerId: row.owner_id,
    provider: row.provider,
    authType: row.auth_type === 'oauth_token' ? 'oauth_token' : 'api_key',
    label: row.label,
    redactedPreview: row.redacted_preview,
    keyFingerprint: row.key_fingerprint,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

  const envelope: EncryptedEnvelope = Object.freeze({
    version: 1,
    alg: 'aes-256-gcm',
    iv: row.iv_hex,
    authTag: row.auth_tag_hex,
    ciphertext: row.ciphertext_hex,
    keyFingerprint: row.key_fingerprint,
  });

  return Object.freeze({ meta, envelope });
}

export class CredentialVault {
  private readonly masterKey: Buffer;
  private readonly keyFingerprint: string;
  private readonly now: () => Date;
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private closed = false;

  constructor(options: CredentialVaultOptions = {}) {
    this.masterKey = deriveMasterKey(options.masterKey, options.allowEphemeral === true);
    this.keyFingerprint = computeKeyFingerprint(this.masterKey);
    this.now = options.now ?? (() => new Date());

    if (options.db) {
      this.db = options.db;
      this.ownsDb = false;
    } else {
      const dbPath = options.sqlitePath ?? process.env.QUANT_ROUTER_SQLITE_PATH ?? ':memory:';
      this.db = openVaultDatabase(dbPath);
      this.ownsDb = true;
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS byo_provider_credentials (
        account_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        auth_type TEXT NOT NULL CHECK (auth_type IN ('api_key', 'oauth_token')),
        label TEXT NOT NULL,
        redacted_preview TEXT NOT NULL,
        key_fingerprint TEXT NOT NULL,
        envelope_version INTEGER NOT NULL,
        envelope_alg TEXT NOT NULL,
        iv_hex TEXT NOT NULL,
        auth_tag_hex TEXT NOT NULL,
        ciphertext_hex TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_vault_owner ON byo_provider_credentials(owner_id);
    `);
  }

  getKeyFingerprint(): string {
    return this.keyFingerprint;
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

  /**
   * Encrypt and store a BYO API key or OAuth token at rest using AES-256-GCM
   * with a fresh 12-byte random IV and context-bound AAD.
   * Returns ONLY redacted metadata — never plaintext.
   */
  store(input: StoreCredentialInput): StoredCredentialMetadata {
    if (!isNonEmptyString(input?.accountId)) {
      throw createRouterError('accountId is required', 400, 'INVALID_REQUEST');
    }
    if (!isNonEmptyString(input.ownerId)) {
      throw createRouterError('ownerId is required', 400, 'INVALID_REQUEST');
    }
    if (!isNonEmptyString(input.provider)) {
      throw createRouterError('provider is required', 400, 'INVALID_REQUEST');
    }
    if (!isNonEmptyString(input.secret)) {
      throw createRouterError('secret is required', 400, 'INVALID_REQUEST');
    }

    const iv = randomBytes(IV_BYTES);
    const aad = buildAad(input.accountId, input.ownerId, input.provider);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    cipher.setAAD(aad);

    const encrypted = Buffer.concat([cipher.update(input.secret, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const nowIso = this.now().toISOString();
    const existingRow = this.db
      .prepare('SELECT created_at FROM byo_provider_credentials WHERE account_id = ?')
      .get(input.accountId) as { created_at: string } | undefined;

    const createdAt = existingRow?.created_at ?? nowIso;
    const authType: CredentialAuthType = input.authType ?? 'api_key';
    const label = input.label ?? `${input.provider}:${input.accountId}`;
    const redactedPreview = redactSecret(input.secret);
    const ivHex = iv.toString('hex');
    const authTagHex = authTag.toString('hex');
    const ciphertextHex = encrypted.toString('hex');

    this.db
      .prepare(
        `INSERT INTO byo_provider_credentials (
          account_id, owner_id, provider, auth_type, label, redacted_preview,
          key_fingerprint, envelope_version, envelope_alg,
          iv_hex, auth_tag_hex, ciphertext_hex, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id) DO UPDATE SET
          owner_id = excluded.owner_id,
          provider = excluded.provider,
          auth_type = excluded.auth_type,
          label = excluded.label,
          redacted_preview = excluded.redacted_preview,
          key_fingerprint = excluded.key_fingerprint,
          envelope_version = excluded.envelope_version,
          envelope_alg = excluded.envelope_alg,
          iv_hex = excluded.iv_hex,
          auth_tag_hex = excluded.auth_tag_hex,
          ciphertext_hex = excluded.ciphertext_hex,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.accountId,
        input.ownerId,
        input.provider,
        authType,
        label,
        redactedPreview,
        this.keyFingerprint,
        1,
        'aes-256-gcm',
        ivHex,
        authTagHex,
        ciphertextHex,
        createdAt,
        nowIso,
      );

    return Object.freeze({
      accountId: input.accountId,
      ownerId: input.ownerId,
      provider: input.provider,
      authType,
      label,
      redactedPreview,
      keyFingerprint: this.keyFingerprint,
      createdAt,
      updatedAt: nowIso,
    });
  }

  /**
   * Decrypt a stored secret strictly inside the proxy execution path.
   * Validates AAD context and GCM authentication tag; rejects any tampering.
   */
  decrypt(accountId: string, expectedOwnerId?: string, expectedProvider?: string): string {
    const row = this.db
      .prepare('SELECT * FROM byo_provider_credentials WHERE account_id = ?')
      .get(accountId) as VaultRow | undefined;

    if (!row) {
      throw createRouterError(
        `Credential not found for account '${accountId}'`,
        404,
        'CREDENTIAL_NOT_FOUND',
      );
    }

    const record = rowToRecord(row);
    const ownerId = expectedOwnerId ?? record.meta.ownerId;
    const provider = expectedProvider ?? record.meta.provider;

    try {
      const iv = Buffer.from(record.envelope.iv, 'hex');
      const authTag = Buffer.from(record.envelope.authTag, 'hex');
      const ciphertext = Buffer.from(record.envelope.ciphertext, 'hex');

      if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
        throw new Error('Malformed IV or authentication tag length');
      }

      const decipher = createDecipheriv('aes-256-gcm', this.masterKey, iv, {
        authTagLength: AUTH_TAG_BYTES,
      });
      decipher.setAAD(buildAad(accountId, ownerId, provider));
      decipher.setAuthTag(authTag);

      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return plaintext.toString('utf8');
    } catch (err) {
      throw createRouterError(
        `AES-256-GCM decryption failed for account '${accountId}': authentication tag mismatch or tampered payload`,
        500,
        'DECRYPTION_FAILED',
        { accountId, cause: err instanceof Error ? err.message : 'decrypt_error' },
      );
    }
  }

  /**
   * Return redacted metadata for a single account (zero plaintext).
   */
  getMetadata(accountId: string): StoredCredentialMetadata | undefined {
    const row = this.db
      .prepare('SELECT * FROM byo_provider_credentials WHERE account_id = ?')
      .get(accountId) as VaultRow | undefined;
    return row ? rowToRecord(row).meta : undefined;
  }

  /**
   * List redacted metadata for all stored credentials (optionally filtered by ownerId).
   * Guaranteed NEVER to return plaintext secrets or encrypted blobs.
   */
  listMetadata(ownerId?: string): readonly StoredCredentialMetadata[] {
    const rows = (
      ownerId !== undefined
        ? this.db
            .prepare(
              'SELECT * FROM byo_provider_credentials WHERE owner_id = ? ORDER BY created_at ASC, account_id ASC',
            )
            .all(ownerId)
        : this.db
            .prepare(
              'SELECT * FROM byo_provider_credentials ORDER BY created_at ASC, account_id ASC',
            )
            .all()
    ) as unknown as VaultRow[];

    return Object.freeze(rows.map((row) => rowToRecord(row).meta));
  }

  /**
   * Export encrypted record (ciphertext + IV + authTag + redacted meta, never plaintext)
   * for persistence, backup, or integrity verification.
   */
  exportEncryptedRecord(accountId: string): EncryptedVaultRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM byo_provider_credentials WHERE account_id = ?')
      .get(accountId) as VaultRow | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  /**
   * Restore a persisted encrypted record into the vault.
   */
  importEncryptedRecord(record: EncryptedVaultRecord): void {
    this.db
      .prepare(
        `INSERT INTO byo_provider_credentials (
          account_id, owner_id, provider, auth_type, label, redacted_preview,
          key_fingerprint, envelope_version, envelope_alg,
          iv_hex, auth_tag_hex, ciphertext_hex, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id) DO UPDATE SET
          owner_id = excluded.owner_id,
          provider = excluded.provider,
          auth_type = excluded.auth_type,
          label = excluded.label,
          redacted_preview = excluded.redacted_preview,
          key_fingerprint = excluded.key_fingerprint,
          envelope_version = excluded.envelope_version,
          envelope_alg = excluded.envelope_alg,
          iv_hex = excluded.iv_hex,
          auth_tag_hex = excluded.auth_tag_hex,
          ciphertext_hex = excluded.ciphertext_hex,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.meta.accountId,
        record.meta.ownerId,
        record.meta.provider,
        record.meta.authType,
        record.meta.label,
        record.meta.redactedPreview,
        record.envelope.keyFingerprint,
        record.envelope.version,
        record.envelope.alg,
        record.envelope.iv,
        record.envelope.authTag,
        record.envelope.ciphertext,
        record.meta.createdAt,
        record.meta.updatedAt,
      );
  }

  delete(accountId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM byo_provider_credentials WHERE account_id = ?')
      .run(accountId);
    return Number(result.changes) > 0;
  }
}
