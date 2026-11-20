-- QuantPlatform Isolated PostgreSQL Schema (ADR-001)
-- Covers: QuantPay double-entry ledger + UsageGate, QuantRouter BYO pool, QuantBackbone signals/chunks
CREATE SCHEMA IF NOT EXISTS quant_platform;

CREATE TABLE IF NOT EXISTS quant_platform.ledger_accounts (
  account_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CREDITS',
  balance_minor BIGINT NOT NULL DEFAULT 0,
  held_minor BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quant_platform.ledger_entries (
  entry_id UUID PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  debit_account_id TEXT NOT NULL REFERENCES quant_platform.ledger_accounts(account_id),
  credit_account_id TEXT NOT NULL REFERENCES quant_platform.ledger_accounts(account_id),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quant_platform.byo_provider_accounts (
  account_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  tier TEXT NOT NULL,
  encrypted_secret BYTEA NOT NULL,
  rate_limit_reset_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quant_platform.user_interest_signals (
  event_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  app TEXT NOT NULL,
  event_type TEXT NOT NULL,
  creator_id TEXT,
  category TEXT NOT NULL,
  weight DOUBLE PRECISION NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_platform_signals_user ON quant_platform.user_interest_signals(user_id, occurred_at DESC);
