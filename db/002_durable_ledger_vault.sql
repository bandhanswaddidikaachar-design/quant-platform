-- QuantPlatform Transactional Migration 002 (Tickets W0-06 & S1-01)
-- Isolated PostgreSQL Schema `quant_platform` (ADR-001: zero cross-schema FKs)
-- Durable backing DDL for:
--   1. QuantRouter CredentialVault (AES-256-GCM encrypted envelopes + AAD metadata)
--   2. QuantPay QuantLedger (append-only double-entry transactions, entries & idempotency keys)
--   3. QuantPay UsageGate (overage policies & atomic reservations)

BEGIN;

CREATE SCHEMA IF NOT EXISTS quant_platform;

-- ============================================================================
-- 1. QuantRouter AES-256-GCM Credential Vault (W0-06)
-- ============================================================================
CREATE TABLE IF NOT EXISTS quant_platform.vault_credentials (
  account_id        TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL,
  provider          TEXT NOT NULL,
  auth_type         TEXT NOT NULL CHECK (auth_type IN ('api_key', 'oauth_token')),
  label             TEXT NOT NULL,
  redacted_preview  TEXT NOT NULL,
  key_fingerprint   TEXT NOT NULL,
  envelope_version  SMALLINT NOT NULL DEFAULT 1 CHECK (envelope_version = 1),
  envelope_alg      TEXT NOT NULL DEFAULT 'aes-256-gcm' CHECK (envelope_alg = 'aes-256-gcm'),
  iv_hex            TEXT NOT NULL CHECK (char_length(iv_hex) = 24),
  auth_tag_hex      TEXT NOT NULL CHECK (char_length(auth_tag_hex) = 32),
  ciphertext_hex    TEXT NOT NULL CHECK (char_length(ciphertext_hex) > 0),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vault_credentials_owner
  ON quant_platform.vault_credentials (owner_id, created_at ASC);

-- ============================================================================
-- 2. QuantPay Append-Only Double-Entry Financial Ledger (S1-01)
-- ============================================================================
CREATE TABLE IF NOT EXISTS quant_platform.quant_ledger_transactions (
  id               TEXT PRIMARY KEY,
  idempotency_key  TEXT NOT NULL UNIQUE,
  kind             TEXT NOT NULL,
  metadata         JSONB,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quant_platform.quant_ledger_entries (
  sequence         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id               TEXT NOT NULL UNIQUE,
  transaction_id   TEXT NOT NULL REFERENCES quant_platform.quant_ledger_transactions(id),
  idempotency_key  TEXT NOT NULL,
  account_id       TEXT NOT NULL,
  account_type     TEXT NOT NULL CHECK (account_type IN (
    'USER_WALLET',
    'RESERVATION_HOLD',
    'CREATOR_EARNINGS',
    'PLATFORM_TREASURY',
    'EXTERNAL_RAIL'
  )),
  owner_id         TEXT NOT NULL,
  bucket           TEXT NOT NULL CHECK (bucket IN ('DAILY', 'MONTHLY', 'PURCHASED')),
  direction        TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  amount           BIGINT NOT NULL CHECK (amount > 0),
  signed_amount    BIGINT NOT NULL CHECK (signed_amount <> 0),
  kind             TEXT NOT NULL,
  reason           TEXT,
  metadata         JSONB,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_quant_ledger_entries_account
  ON quant_platform.quant_ledger_entries (account_type, owner_id, bucket);

CREATE INDEX IF NOT EXISTS idx_quant_ledger_entries_tx
  ON quant_platform.quant_ledger_entries (transaction_id);

CREATE INDEX IF NOT EXISTS idx_quant_ledger_entries_idem
  ON quant_platform.quant_ledger_entries (idempotency_key);

-- Enforce strict append-only immutability on ledger tables.
CREATE OR REPLACE FUNCTION quant_platform.reject_ledger_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'QuantLedger is strictly append-only; % on % is forbidden', TG_OP, TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_quant_ledger_tx_immutable ON quant_platform.quant_ledger_transactions;
CREATE TRIGGER trg_quant_ledger_tx_immutable
  BEFORE UPDATE OR DELETE ON quant_platform.quant_ledger_transactions
  FOR EACH ROW
  EXECUTE FUNCTION quant_platform.reject_ledger_mutation();

DROP TRIGGER IF EXISTS trg_quant_ledger_entries_immutable ON quant_platform.quant_ledger_entries;
CREATE TRIGGER trg_quant_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON quant_platform.quant_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION quant_platform.reject_ledger_mutation();

-- Enforce zero-sum double-entry conservation at transaction commit time.
CREATE OR REPLACE FUNCTION quant_platform.verify_ledger_tx_zero_sum()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  net_sum BIGINT;
BEGIN
  SELECT COALESCE(SUM(signed_amount), 0)
    INTO net_sum
    FROM quant_platform.quant_ledger_entries
   WHERE transaction_id = NEW.transaction_id;

  IF net_sum <> 0 THEN
    RAISE EXCEPTION 'Double-entry zero-sum conservation violated for transaction % (sum=%)', NEW.transaction_id, net_sum;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_quant_ledger_zero_sum ON quant_platform.quant_ledger_entries;
CREATE CONSTRAINT TRIGGER trg_quant_ledger_zero_sum
  AFTER INSERT ON quant_platform.quant_ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION quant_platform.verify_ledger_tx_zero_sum();

-- ============================================================================
-- 3. QuantPay Fail-Closed UsageGate Policies & Reservations (S1-01)
-- ============================================================================
CREATE TABLE IF NOT EXISTS quant_platform.usage_overage_policies (
  owner_id               TEXT PRIMARY KEY,
  enabled                BOOLEAN NOT NULL DEFAULT FALSE,
  monthly_limit_credits  BIGINT NOT NULL DEFAULT 0 CHECK (monthly_limit_credits >= 0),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quant_platform.usage_reservations (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL,
  action_key        TEXT NOT NULL,
  kind              TEXT NOT NULL,
  estimated_cost    BIGINT NOT NULL CHECK (estimated_cost >= 0),
  actual_cost       BIGINT CHECK (actual_cost IS NULL OR actual_cost >= 0),
  refunded_credits  BIGINT CHECK (refunded_credits IS NULL OR refunded_credits >= 0),
  status            TEXT NOT NULL CHECK (status IN ('OPEN', 'SETTLED', 'RELEASED', 'EXPIRED')),
  funding_slices    JSONB NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at        TIMESTAMPTZ NOT NULL,
  settled_at        TIMESTAMPTZ,
  released_at       TIMESTAMPTZ,
  release_reason    TEXT,
  metadata          JSONB,
  CONSTRAINT uq_usage_reservation_owner_action UNIQUE (owner_id, action_key)
);

CREATE INDEX IF NOT EXISTS idx_usage_reservations_owner_status
  ON quant_platform.usage_reservations (owner_id, status);

CREATE INDEX IF NOT EXISTS idx_usage_reservations_expiry
  ON quant_platform.usage_reservations (status, expires_at);

COMMIT;
