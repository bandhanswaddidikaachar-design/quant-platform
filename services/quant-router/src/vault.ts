// ============================================================================
// QuantRouter — AES-256-GCM Encrypted Credential Vault (CredentialVault)
// ============================================================================
//
// SECURITY GUARANTEES:
//   1. ENCRYPTED AT REST: Every BYO API key / OAuth token is encrypted with
//      AES-256-GCM using a fresh CSPRNG 12-byte IV per write + 16-byte auth tag.
//   2. CONTEXT-BOUND AAD: Additional Authenticated Data binds
//      `accountId:ownerId:provider` into the GCM tag, defeating ciphertext
//      transplantation across accounts or owners.
//   3. TAMPER REJECTION: Any bit flip in ciphertext, IV, authTag, or AAD fails
//      GCM verification cleanly with DECRYPTION_FAILED.
//   4. ZERO SECRET LEAKAGE: Store & listing methods NEVER return plaintext
//      secrets or raw ciphertext — only redacted previews (`sk-...abcd`).

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from 'node:crypto';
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
   * Defaults to process.env.QUANT_ROUTER_VAULT_KEY or a fresh ephemeral 32-byte CSPRNG key.
   */
  readonly masterKey?: Buffer | string;
  readonly now?: () => Date;
}

const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const SCRYPT_SALT = Buffer.from('quant-router-aes256gcm-vault-v1', 'utf8');

function deriveMasterKey(input?: Buffer | string): Buffer {
  if (input === undefined) {
    const envKey = process.env.QUANT_ROUTER_VAULT_KEY;
    if (envKey && envKey.trim().length > 0) {
      return deriveMasterKey(envKey.trim());
    }
    return randomBytes(32);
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

export class CredentialVault {
  private readonly masterKey: Buffer;
  private readonly keyFingerprint: string;
  private readonly now: () => Date;
  private readonly records = new Map<string, EncryptedVaultRecord>();

  constructor(options: CredentialVaultOptions = {}) {
    this.masterKey = deriveMasterKey(options.masterKey);
    this.keyFingerprint = computeKeyFingerprint(this.masterKey);
    this.now = options.now ?? (() => new Date());
  }

  getKeyFingerprint(): string {
    return this.keyFingerprint;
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
    const existing = this.records.get(input.accountId);

    const meta: StoredCredentialMetadata = Object.freeze({
      accountId: input.accountId,
      ownerId: input.ownerId,
      provider: input.provider,
      authType: input.authType ?? 'api_key',
      label: input.label ?? `${input.provider}:${input.accountId}`,
      redactedPreview: redactSecret(input.secret),
      keyFingerprint: this.keyFingerprint,
      createdAt: existing?.meta.createdAt ?? nowIso,
      updatedAt: nowIso,
    });

    const envelope: EncryptedEnvelope = Object.freeze({
      version: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('hex'),
      authTag: authTag.toString('hex'),
      ciphertext: encrypted.toString('hex'),
      keyFingerprint: this.keyFingerprint,
    });

    this.records.set(input.accountId, Object.freeze({ meta, envelope }));
    return meta;
  }

  /**
   * Decrypt a stored secret strictly inside the proxy execution path.
   * Validates AAD context and GCM authentication tag; rejects any tampering.
   */
  decrypt(accountId: string, expectedOwnerId?: string, expectedProvider?: string): string {
    const record = this.records.get(accountId);
    if (!record) {
      throw createRouterError(
        `Credential not found for account '${accountId}'`,
        404,
        'CREDENTIAL_NOT_FOUND',
      );
    }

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
    return this.records.get(accountId)?.meta;
  }

  /**
   * List redacted metadata for all stored credentials (optionally filtered by ownerId).
   * Guaranteed NEVER to return plaintext secrets or encrypted blobs.
   */
  listMetadata(ownerId?: string): readonly StoredCredentialMetadata[] {
    const out: StoredCredentialMetadata[] = [];
    for (const record of this.records.values()) {
      if (ownerId !== undefined && record.meta.ownerId !== ownerId) continue;
      out.push(record.meta);
    }
    return Object.freeze(out);
  }

  /**
   * Export encrypted record (ciphertext + IV + authTag + redacted meta, never plaintext)
   * for persistence, backup, or integrity verification.
   */
  exportEncryptedRecord(accountId: string): EncryptedVaultRecord | undefined {
    const rec = this.records.get(accountId);
    if (!rec) return undefined;
    return Object.freeze({
      meta: Object.freeze({ ...rec.meta }),
      envelope: Object.freeze({ ...rec.envelope }),
    });
  }

  /**
   * Restore a persisted encrypted record into the vault.
   */
  importEncryptedRecord(record: EncryptedVaultRecord): void {
    this.records.set(
      record.meta.accountId,
      Object.freeze({
        meta: Object.freeze({ ...record.meta }),
        envelope: Object.freeze({ ...record.envelope }),
      }),
    );
  }

  delete(accountId: string): boolean {
    return this.records.delete(accountId);
  }
}
