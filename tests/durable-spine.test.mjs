import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// Resolve TypeScript NodeNext `.js` relative specifiers directly to `.ts` source files
// so Node 24 runs the TypeScript modules cleanly without a workspace-wide build.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.startsWith('.') &&
      specifier.endsWith('.js') &&
      context.parentURL?.endsWith('.ts')
    ) {
      const tsSpecifier = specifier.slice(0, -3) + '.ts';
      const candidatePath = fileURLToPath(new URL(tsSpecifier, context.parentURL));
      if (fs.existsSync(candidatePath)) {
        return nextResolve(tsSpecifier, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const authMod = await import('../packages/core-sdk/src/auth.ts');
const registryMod = await import('../packages/core-sdk/src/registry.ts');
const quantIdMod = await import('../packages/core-sdk/src/quant-id/index.ts');
const { CredentialVault } = await import('../services/quant-router/src/vault.ts');
const { QuantRouterError } = await import('../services/quant-router/src/errors.ts');
const { createQuantRouterServer } = await import('../services/quant-router/src/server.ts');
const { QuantLedger } = await import('../services/quant-pay/src/ledger.ts');
const { UsageGate } = await import('../services/quant-pay/src/usage-gate.ts');
const { createQuantPayServer } = await import('../services/quant-pay/src/server.ts');
const { createQuantBackboneServer } = await import('../services/quant-backbone/src/server.ts');

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-durable-spine-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function withEnv(overrides, fn) {
  const previous = {};
  for (const [k, v] of Object.entries(overrides)) {
    previous[k] = process.env[k];
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
}

describe('W0-06: Single QuantID Issuer (https://id.quantmail.in/oidc) & Ory Removal', () => {
  it('switches DEFAULT_QUANT_ISSUER and registry defaults to https://id.quantmail.in/oidc', () => {
    assert.equal(authMod.DEFAULT_QUANT_ISSUER, 'https://id.quantmail.in/oidc');
    assert.equal(quantIdMod.DEFAULT_QUANT_ID_ISSUER, 'https://id.quantmail.in/oidc');
    assert.equal(registryMod.QUANT_ID_ISSUER, 'https://id.quantmail.in/oidc');

    const identitySpec = registryMod.QUANT_PLATFORM_SERVICES['quant-identity'];
    assert.equal(identitySpec.domain, 'id.quantmail.in');
    assert.equal(identitySpec.issuer, 'https://id.quantmail.in/oidc');
    assert.equal(identitySpec.deprecated, true);

    const platformRepo = registryMod.QUANT_REPOS['quant-platform'];
    assert.equal(platformRepo.domains.includes('auth.quantrinity.in'), false);
  });

  it('disables Ory Hydra/Kratos bridge fail-closed and signs/verifies under id.quantmail.in/oidc', () => {
    assert.throws(
      () => authMod.createOryHydraJwksBridgeConfig('https://auth.quantrinity.in'),
      (err) =>
        err instanceof authMod.QuantAuthError && err.code === 'LEGACY_BRIDGE_DISABLED',
    );

    const secret = 'quant-id-single-issuer-test-secret-32b!';
    const nowSec = 1_770_000_000;
    const token = authMod.signQuantToken(
      {
        sub: '01937c80-0000-7000-8000-000000000001',
        tenantId: 'tenant-main',
        scopes: ['mail:read'],
      },
      secret,
      { nowSeconds: nowSec, ttlSeconds: 300 },
    );

    const verified = authMod.verifyQuantToken(token, secret, {
      expectedIssuer: 'https://id.quantmail.in/oidc',
      nowSeconds: nowSec + 10,
    });
    assert.equal(verified.iss, 'https://id.quantmail.in/oidc');

    const legacyToken = authMod.signQuantToken(
      {
        sub: '01937c80-0000-7000-8000-000000000001',
        tenantId: 'tenant-main',
        scopes: ['mail:read'],
        iss: 'https://auth.quantrinity.in',
      },
      secret,
      { nowSeconds: nowSec, ttlSeconds: 300 },
    );
    assert.throws(
      () =>
        authMod.verifyQuantToken(legacyToken, secret, {
          expectedIssuer: authMod.DEFAULT_QUANT_ISSUER,
          nowSeconds: nowSec + 10,
        }),
      (err) => err instanceof authMod.QuantAuthError && err.code === 'INVALID_ISSUER',
    );

    const kratosYml = fs.readFileSync(path.join(REPO_ROOT, 'infra/ory/kratos.yml'), 'utf8');
    assert.match(kratosYml, /disabled:\s*true/);
    assert.match(kratosYml, /https:\/\/id\.quantmail\.in\/oidc/);

    const composeYml = fs.readFileSync(
      path.join(REPO_ROOT, 'infra/docker-compose.spine.yml'),
      'utf8',
    );
    assert.equal(/^\s+ory-kratos:/m.test(composeYml), false);
    assert.equal(/^\s+ory-hydra:/m.test(composeYml), false);
  });
});

describe('W0-06: Fail-Closed CredentialVault & Durable SQLite WAL Persistence', () => {
  it('throws MISSING_MASTER_KEY fail-closed when master key is absent', () => {
    withEnv(
      {
        QUANT_ROUTER_VAULT_KEY: undefined,
        ALLOW_EPHEMERAL_DEV_VAULT: undefined,
        NODE_ENV: 'development',
      },
      () => {
        assert.throws(
          () => new CredentialVault(),
          (err) => err instanceof QuantRouterError && err.code === 'MISSING_MASTER_KEY',
        );
      },
    );

    // Even if ALLOW_EPHEMERAL_DEV_VAULT=true, production must STILL fail closed.
    withEnv(
      {
        QUANT_ROUTER_VAULT_KEY: undefined,
        ALLOW_EPHEMERAL_DEV_VAULT: 'true',
        NODE_ENV: 'production',
      },
      () => {
        assert.throws(
          () => new CredentialVault({ allowEphemeral: true }),
          (err) => err instanceof QuantRouterError && err.code === 'MISSING_MASTER_KEY',
        );
      },
    );

    // Explicit dev opt-in works only outside production.
    withEnv(
      {
        QUANT_ROUTER_VAULT_KEY: undefined,
        ALLOW_EPHEMERAL_DEV_VAULT: 'true',
        NODE_ENV: 'test',
      },
      () => {
        const devVault = new CredentialVault();
        try {
          const meta = devVault.store({
            accountId: 'dev-1',
            ownerId: 'owner-1',
            provider: 'openai',
            secret: 'sk-dev-ephemeral-123456',
          });
          assert.equal(meta.accountId, 'dev-1');
          assert.equal(devVault.decrypt('dev-1', 'owner-1', 'openai'), 'sk-dev-ephemeral-123456');
        } finally {
          devVault.close();
        }
      },
    );
  });

  it('persists encrypted vault records across re-instantiation on disk with WAL mode', () => {
    withTempDir((dir) => {
      const sqlitePath = path.join(dir, 'vault.sqlite');
      const masterKey = 'quant-vault-durable-master-key-2026!';
      const secret = 'AIzaSy-Durable-Vault-Test-Secret-9988';

      const v1 = new CredentialVault({ masterKey, sqlitePath });
      try {
        const meta = v1.store({
          accountId: 'acct-durable-1',
          ownerId: 'alice',
          provider: 'gemini',
          secret,
          label: 'Alice Primary Gemini',
        });
        assert.equal(meta.redactedPreview, 'AIz...9988');
      } finally {
        v1.close();
      }

      // Verify WAL mode is active on disk.
      const probe = new DatabaseSync(sqlitePath);
      try {
        const mode = probe.prepare('PRAGMA journal_mode').get();
        assert.equal(mode.journal_mode, 'wal');
      } finally {
        probe.close();
      }

      // Re-instantiate against the same SQLite file (simulating process restart).
      const v2 = new CredentialVault({ masterKey, sqlitePath });
      try {
        const list = v2.listMetadata('alice');
        assert.equal(list.length, 1);
        assert.equal(list[0].accountId, 'acct-durable-1');
        assert.equal(list[0].redactedPreview, 'AIz...9988');
        assert.equal(v2.decrypt('acct-durable-1', 'alice', 'gemini'), secret);
      } finally {
        v2.close();
      }

      // Wrong master key must fail closed with DECRYPTION_FAILED after restart.
      const vWrong = new CredentialVault({ masterKey: 'wrong-master-key-2026!', sqlitePath });
      try {
        assert.throws(
          () => vWrong.decrypt('acct-durable-1', 'alice', 'gemini'),
          (err) => err instanceof QuantRouterError && err.code === 'DECRYPTION_FAILED',
        );
      } finally {
        vWrong.close();
      }
    });
  });
});

describe('S1-01: Durable QuantLedger & UsageGate SQLite WAL Persistence', () => {
  it('persists ledger entries, idempotency keys, overage policies, and reservations across restarts', () => {
    withTempDir((dir) => {
      const sqlitePath = path.join(dir, 'quant-pay.sqlite');
      let nowMs = Date.parse('2026-12-10T08:00:00.000Z');
      const clock = () => new Date(nowMs);

      let openReservationId;

      // Process 1: topup, grant daily allowance, set overage policy, settle 1 reservation, leave 1 OPEN.
      const ledger1 = new QuantLedger({ sqlitePath, now: clock });
      const gate1 = new UsageGate(ledger1, { defaultDailyAllowance: 100, now: clock });
      try {
        gate1.setOveragePolicy('alice', { enabled: true, monthlyLimitCredits: 250 });
        gate1.grantDailyAllowance('alice', '2026-12-10', 100);
        ledger1.transfer({
          idempotencyKey: 'topup-alice-persist-1',
          from: { type: 'EXTERNAL_RAIL', ownerId: 'topup', bucket: 'PURCHASED' },
          to: { type: 'USER_WALLET', ownerId: 'alice', bucket: 'PURCHASED' },
          amount: 500,
          kind: 'topup',
        });

        // Reserve 60 -> settle 40 (refund 20 back to DAILY).
        const r1 = gate1.reserve({
          ownerId: 'alice',
          actionKey: 'act-settled-before-restart',
          kind: 'ai.chat',
          estimatedCredits: 60,
        });
        gate1.settle({ reservationId: r1.reservation.id }, 40);

        // Reserve 90 (draws remaining 60 DAILY + 30 PURCHASED) and leave OPEN across restart.
        const r2 = gate1.reserve({
          ownerId: 'alice',
          actionKey: 'act-open-across-restart',
          kind: 'ai.video',
          estimatedCredits: 90,
        });
        openReservationId = r2.reservation.id;

        assert.deepEqual(ledger1.getWalletBreakdown('alice'), {
          ownerId: 'alice',
          daily: 0,
          monthly: 0,
          purchased: 470,
          total: 470,
          held: 90,
          earned: 0,
        });
      } finally {
        gate1.close();
        ledger1.close();
      }

      const entriesBeforeRestart = (() => {
        const probe = new DatabaseSync(sqlitePath);
        try {
          const mode = probe.prepare('PRAGMA journal_mode').get();
          assert.equal(mode.journal_mode, 'wal');
          return probe.prepare('SELECT COUNT(*) AS cnt FROM quant_ledger_entries').get().cnt;
        } finally {
          probe.close();
        }
      })();

      // Process 2: fresh instances backed by the same SQLite file on disk.
      const ledger2 = new QuantLedger({ sqlitePath, now: clock });
      const gate2 = new UsageGate(ledger2, { defaultDailyAllowance: 100, now: clock });
      try {
        assert.equal(ledger2.getEntryCount(), entriesBeforeRestart);
        assert.equal(ledger2.verifyInvariants().valid, true);
        assert.deepEqual(gate2.getOveragePolicy('alice'), {
          enabled: true,
          monthlyLimitCredits: 250,
        });

        // Idempotency keys survive restart (no duplicate entries on replay!).
        const topupReplay = ledger2.transfer({
          idempotencyKey: 'topup-alice-persist-1',
          from: { type: 'EXTERNAL_RAIL', ownerId: 'topup', bucket: 'PURCHASED' },
          to: { type: 'USER_WALLET', ownerId: 'alice', bucket: 'PURCHASED' },
          amount: 500,
          kind: 'topup',
        });
        assert.equal(topupReplay.replayed, true);
        assert.equal(ledger2.getEntryCount(), entriesBeforeRestart);

        const dailyReplay = gate2.grantDailyAllowance('alice', '2026-12-10', 100);
        assert.equal(dailyReplay.replayed, true);

        const reserveReplay = gate2.reserve({
          ownerId: 'alice',
          actionKey: 'act-open-across-restart',
          kind: 'ai.video',
          estimatedCredits: 90,
        });
        assert.equal(reserveReplay.replayed, true);
        assert.equal(reserveReplay.reservation.id, openReservationId);
        assert.equal(ledger2.getEntryCount(), entriesBeforeRestart);

        // Settle the pre-restart OPEN reservation for actualCost = 50 -> refunds 40 (30 PURCHASED + 10 DAILY)!
        const settledAfterRestart = gate2.settle({ reservationId: openReservationId }, 50);
        assert.equal(settledAfterRestart.replayed, false);
        assert.equal(settledAfterRestart.chargedCredits, 50);
        assert.equal(settledAfterRestart.refundedCredits, 40);

        assert.deepEqual(ledger2.getWalletBreakdown('alice'), {
          ownerId: 'alice',
          daily: 10,
          monthly: 0,
          purchased: 500,
          total: 510,
          held: 0,
          earned: 0,
        });
        assert.equal(ledger2.getBalance('PLATFORM_TREASURY', 'usage_treasury'), 90);
        assert.equal(ledger2.verifyInvariants().valid, true);
      } finally {
        gate2.close();
        ledger2.close();
      }
    });
  });

  it('provides transactional Postgres migration 002_durable_ledger_vault.sql and enforces zero UI apps (ADR-031)', async () => {
    const sqlPath = path.join(REPO_ROOT, 'db/002_durable_ledger_vault.sql');
    assert.equal(fs.existsSync(sqlPath), true);
    const sql = fs.readFileSync(sqlPath, 'utf8');
    assert.match(sql, /CREATE SCHEMA IF NOT EXISTS quant_platform;/);
    assert.match(sql, /quant_platform\.vault_credentials/);
    assert.match(sql, /quant_platform\.quant_ledger_transactions/);
    assert.match(sql, /quant_platform\.quant_ledger_entries/);
    assert.match(sql, /quant_platform\.usage_overage_policies/);
    assert.match(sql, /quant_platform\.usage_reservations/);
    assert.equal(/REFERENCES\s+quant_(?!platform\b)/i.test(sql), false);

    // Ensure embedded HTML UI modules are removed per ADR-031.
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, 'services/quant-pay/src/quant-pay-ui.ts')),
      false,
    );
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, 'services/quant-router/src/quant-router-ui.ts')),
      false,
    );
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, 'services/quant-backbone/src/quant-backbone-ui.ts')),
      false,
    );

    const pay = createQuantPayServer();
    const router = createQuantRouterServer({
      vaultOptions: { masterKey: 'test-headless-router-key-32bytes!!' },
    });
    const backbone = createQuantBackboneServer();

    try {
      const [p, r, b] = await Promise.all([
        pay.listen(0, '127.0.0.1'),
        router.listen(0, '127.0.0.1'),
        backbone.listen(0, '127.0.0.1'),
      ]);

      for (const baseUrl of [p.url, r.url, b.url]) {
        const res = await fetch(`${baseUrl}/`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type') || '', /application\/json/);
      }
    } finally {
      await Promise.all([pay.close(), router.close(), backbone.close()]);
    }
  });
});
