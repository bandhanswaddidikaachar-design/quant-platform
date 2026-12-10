import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CredentialVault,
  QuantRouterEngine,
  QuantRouterError,
  createQuantRouterServer,
  type QuantRouterServerInstance,
  type UpstreamCallInput,
  type UpstreamTransport,
  type UsageGateFallbackPort,
} from '../src/index.js';

describe('CredentialVault — AES-256-GCM encryption, tamper rejection & zero leakage', () => {
  it('encrypts with fresh 12-byte random IV + 16-byte GCM auth tag and decrypts cleanly', () => {
    const masterKey = randomBytes(32);
    const vault = new CredentialVault({ masterKey });
    const secret = 'sk-proj-quant-live-super-secret-9876543210';

    const meta1 = vault.store({
      accountId: 'acct-1',
      ownerId: 'alice',
      provider: 'openai',
      secret,
      label: 'Alice OpenAI Plus',
    });
    const meta2 = vault.store({
      accountId: 'acct-2',
      ownerId: 'alice',
      provider: 'openai',
      secret,
    });

    // Metadata never leaks plaintext secret.
    expect(JSON.stringify(meta1)).not.toContain(secret);
    expect(meta1.redactedPreview).toBe('sk-...3210');

    const rec1 = vault.exportEncryptedRecord('acct-1')!;
    const rec2 = vault.exportEncryptedRecord('acct-2')!;

    // 12-byte IV = 24 hex chars; 16-byte GCM auth tag = 32 hex chars.
    expect(rec1.envelope.alg).toBe('aes-256-gcm');
    expect(rec1.envelope.iv).toHaveLength(24);
    expect(rec1.envelope.authTag).toHaveLength(32);
    // Distinct random IVs produce distinct ciphertexts for identical plaintext.
    expect(rec1.envelope.iv).not.toBe(rec2.envelope.iv);
    expect(rec1.envelope.ciphertext).not.toBe(rec2.envelope.ciphertext);
    expect(rec1.envelope.ciphertext).not.toContain(Buffer.from(secret).toString('hex'));

    expect(vault.decrypt('acct-1', 'alice', 'openai')).toBe(secret);
    expect(vault.listMetadata('alice')).toHaveLength(2);
    expect(JSON.stringify(vault.listMetadata())).not.toContain(secret);
  });

  it('rejects tampered ciphertext, IV, authTag, or AAD mismatch (DECRYPTION_FAILED)', () => {
    const vault = new CredentialVault({ masterKey: 'quant-router-test-passphrase-2026' });
    vault.store({
      accountId: 'acct-gem',
      ownerId: 'alice',
      provider: 'gemini',
      secret: 'AIzaSyQuantRouterSecretKey123456',
    });

    const original = vault.exportEncryptedRecord('acct-gem')!;

    // 1. Wrong AAD (owner mismatch) fails GCM auth tag check.
    expect(() => vault.decrypt('acct-gem', 'mallory', 'gemini')).toThrowError(QuantRouterError);
    try {
      vault.decrypt('acct-gem', 'mallory', 'gemini');
    } catch (err) {
      expect((err as QuantRouterError).code).toBe('DECRYPTION_FAILED');
    }

    // 2. Flip one byte in ciphertext -> DECRYPTION_FAILED.
    const ctBuf = Buffer.from(original.envelope.ciphertext, 'hex');
    ctBuf[0] = (ctBuf[0]! ^ 0xff) & 0xff;
    vault.importEncryptedRecord({
      meta: original.meta,
      envelope: { ...original.envelope, ciphertext: ctBuf.toString('hex') },
    });
    expect(() => vault.decrypt('acct-gem', 'alice', 'gemini')).toThrowError(/DECRYPTION_FAILED|authentication tag/);

    // 3. Flip one byte in authTag -> DECRYPTION_FAILED.
    const tagBuf = Buffer.from(original.envelope.authTag, 'hex');
    tagBuf[0] = (tagBuf[0]! ^ 0x01) & 0xff;
    vault.importEncryptedRecord({
      meta: original.meta,
      envelope: { ...original.envelope, authTag: tagBuf.toString('hex') },
    });
    expect(() => vault.decrypt('acct-gem', 'alice', 'gemini')).toThrowError(QuantRouterError);

    // 4. Flip one byte in IV -> DECRYPTION_FAILED.
    const ivBuf = Buffer.from(original.envelope.iv, 'hex');
    ivBuf[0] = (ivBuf[0]! ^ 0x80) & 0xff;
    vault.importEncryptedRecord({
      meta: original.meta,
      envelope: { ...original.envelope, iv: ivBuf.toString('hex') },
    });
    expect(() => vault.decrypt('acct-gem', 'alice', 'gemini')).toThrowError(QuantRouterError);
  });
});

describe('QuantRouterEngine — priority/round-robin routing, 429/503 cooldown failover & Quant Credits fallback', () => {
  it('routes by priority tier and round-robins across equal-priority accounts with alias resolution', async () => {
    const calledAccounts: string[] = [];
    const transport: UpstreamTransport = {
      async send(input: UpstreamCallInput) {
        calledAccounts.push(`${input.accountId}:${input.provider}:${input.model}`);
        return {
          status: 200,
          content: `ok from ${input.accountId}`,
          usage: { prompt_tokens: 10, completion_tokens: 15, total_tokens: 25 },
        };
      },
    };

    const engine = new QuantRouterEngine({
      transport,
      vaultOptions: { masterKey: 'test-vault-master-key-quant-router-2026' },
    });
    engine.registerAccount({
      accountId: 'gem-primary-a',
      ownerId: 'alice',
      provider: 'gemini',
      secret: 'gem-secret-a-00001',
      priority: 1,
    });
    engine.registerAccount({
      accountId: 'gem-primary-b',
      ownerId: 'alice',
      provider: 'gemini',
      secret: 'gem-secret-b-00002',
      priority: 1,
    });
    engine.registerAccount({
      accountId: 'groq-backup',
      ownerId: 'alice',
      provider: 'groq',
      secret: 'gsk-backup-secret-00003',
      priority: 5,
    });

    // Alias `quant/auto-fast` must round-robin between priority-1 Gemini accounts and not touch priority-5 backup.
    const r1 = await engine.chatCompletion({
      ownerId: 'alice',
      model: 'quant/auto-fast',
      messages: [{ role: 'user', content: 'ping 1' }],
    });
    const r2 = await engine.chatCompletion({
      ownerId: 'alice',
      model: 'quant/auto-fast',
      messages: [{ role: 'user', content: 'ping 2' }],
    });
    const r3 = await engine.chatCompletion({
      ownerId: 'alice',
      model: 'quant/auto-fast',
      messages: [{ role: 'user', content: 'ping 3' }],
    });

    expect(r1.routing.accountId).toBe('gem-primary-a');
    expect(r2.routing.accountId).toBe('gem-primary-b');
    expect(r3.routing.accountId).toBe('gem-primary-a');
    expect(r1.routing.upstreamModel).toBe('gemini-3.8-flash');
    expect(r1.routing.billingMode).toBe('byo');
    expect(calledAccounts.every((x) => !x.startsWith('groq-backup'))).toBe(true);
  });

  it('automatically cools down a 429/503 account, fails over instantly, and recovers after cooldown', async () => {
    let nowMs = Date.parse('2026-11-20T15:00:00.000Z');
    let failPrimary = true;
    const calls: string[] = [];

    const transport: UpstreamTransport = {
      async send(input) {
        calls.push(input.accountId);
        if (input.accountId === 'claude-1' && failPrimary) {
          return { status: 429, retryAfterMs: 20_000, errorMessage: 'Rate limit reached' };
        }
        if (input.accountId === 'claude-2' && calls.length === 2) {
          return { status: 503, errorMessage: 'Overloaded' };
        }
        return {
          status: 200,
          content: `served by ${input.accountId}`,
          usage: { prompt_tokens: 12, completion_tokens: 20, total_tokens: 32 },
        };
      },
    };

    const engine = new QuantRouterEngine({
      transport,
      vaultOptions: { masterKey: 'test-vault-master-key-quant-router-2026' },
      now: () => new Date(nowMs),
      rateLimitCooldownMs: 20_000,
      serverErrorCooldownMs: 10_000,
    });

    engine.registerAccount({
      accountId: 'claude-1',
      ownerId: 'dev',
      provider: 'anthropic',
      secret: 'sk-ant-primary-111111',
      priority: 1,
    });
    engine.registerAccount({
      accountId: 'claude-2',
      ownerId: 'dev',
      provider: 'anthropic',
      secret: 'sk-ant-secondary-222222',
      priority: 2,
    });
    engine.registerAccount({
      accountId: 'claude-3',
      ownerId: 'dev',
      provider: 'anthropic',
      secret: 'sk-ant-tertiary-333333',
      priority: 3,
    });

    // claude-1 returns 429 -> claude-2 returns 503 -> fails over instantly to claude-3!
    const res1 = await engine.chatCompletion({
      ownerId: 'dev',
      model: 'claude-opus',
      messages: [{ role: 'user', content: 'write rust parser' }],
    });
    expect(res1.routing.accountId).toBe('claude-3');
    expect(res1.routing.provider).toBe('anthropic');
    expect(res1.routing.billingMode).toBe('byo');
    expect(res1.routing.failoverAttempts).toBe(2);
    expect(calls).toEqual(['claude-1', 'claude-2', 'claude-3']);

    // Pool status shows claude-1 & claude-2 in cooldown while claude-3 is healthy.
    const statusDuringCooldown = engine.getPoolStatus('dev');
    expect(statusDuringCooldown.accounts.find((a) => a.accountId === 'claude-1')?.health).toBe(
      'cooldown',
    );
    expect(statusDuringCooldown.accounts.find((a) => a.accountId === 'claude-2')?.health).toBe(
      'cooldown',
    );
    expect(statusDuringCooldown.accounts.find((a) => a.accountId === 'claude-3')?.health).toBe(
      'healthy',
    );

    // Next request while in cooldown skips claude-1 and claude-2 directly.
    const res2 = await engine.chatCompletion({
      ownerId: 'dev',
      model: 'claude-opus',
      messages: [{ role: 'user', content: 'next turn' }],
    });
    expect(res2.routing.accountId).toBe('claude-3');
    expect(res2.routing.failoverAttempts).toBe(0);

    // Advance clock past 20s cooldown -> claude-1 recovers automatically and is prioritized again!
    failPrimary = false;
    nowMs += 25_000;
    const res3 = await engine.chatCompletion({
      ownerId: 'dev',
      model: 'claude-opus',
      messages: [{ role: 'user', content: 'after cooldown' }],
    });
    expect(res3.routing.accountId).toBe('claude-1');
    expect(res3.routing.failoverAttempts).toBe(0);
  });

  it('falls back seamlessly to Quant Credits via UsageGate when BYO pool is exhausted, and fails closed if out of credits', async () => {
    let availableCredits = 100;
    const settledEvents: Array<{ reservationId: string; actualCredits: number }> = [];
    const releasedEvents: Array<{ reservationId: string; reason: string }> = [];
    let failQuantVllm = false;

    const usageGate: UsageGateFallbackPort = {
      reserve({ estimatedCredits }) {
        if (availableCredits < estimatedCredits) {
          throw new QuantRouterError('Insufficient credits for fallback', 402, 'OUT_OF_CREDITS');
        }
        availableCredits -= estimatedCredits;
        return { reservationId: `res_${Date.now()}_${Math.random()}`, estimatedCredits };
      },
      settle({ reservationId, actualCredits }) {
        settledEvents.push({ reservationId, actualCredits });
      },
      release({ reservationId, reason }) {
        releasedEvents.push({ reservationId, reason });
        availableCredits += 5;
      },
    };

    const transport: UpstreamTransport = {
      async send(input) {
        if (input.billingMode === 'byo') {
          return { status: 429, errorMessage: 'BYO quota hit' };
        }
        if (failQuantVllm) {
          return { status: 503, errorMessage: 'vLLM restarting' };
        }
        return {
          status: 200,
          content: 'Quant Sovereign vLLM response',
          usage: { prompt_tokens: 150, completion_tokens: 250, total_tokens: 400 },
        };
      },
    };

    const engine = new QuantRouterEngine({
      transport,
      usageGate,
      vaultOptions: { masterKey: 'test-vault-master-key-quant-router-2026' },
    });
    engine.registerAccount({
      accountId: 'gem-only',
      ownerId: 'alice',
      provider: 'gemini',
      secret: 'AIzaSySecretKeyExhausted1234',
      rpmLimit: 5,
      dailyLimit: 5,
    });

    // BYO account hits 429 -> seamless fallback to Quant Credits!
    const fallbackRes = await engine.chatCompletion({
      ownerId: 'alice',
      model: 'gemini-3.8-flash',
      messages: [{ role: 'user', content: 'keep coding' }],
    });

    expect(fallbackRes.routing.billingMode).toBe('quant-credits');
    expect(fallbackRes.routing.provider).toBe('quant-vllm');
    expect(fallbackRes.routing.accountId).toBe('quant-credits-pool');
    expect(fallbackRes.routing.failoverAttempts).toBe(1);
    expect(fallbackRes.completion.choices[0].message.content).toBe('Quant Sovereign vLLM response');
    expect(settledEvents).toHaveLength(1);
    expect(settledEvents[0]?.actualCredits).toBe(2); // ceil(400 / 200) = 2

    // If Quant vLLM fails, UsageGate reservation MUST be released cleanly.
    failQuantVllm = true;
    await expect(
      engine.chatCompletion({
        ownerId: 'alice',
        model: 'gemini-3.8-flash',
        messages: [{ role: 'user', content: 'transient failure' }],
      }),
    ).rejects.toMatchObject({ statusCode: 502, code: 'UPSTREAM_ERROR' });
    expect(releasedEvents).toHaveLength(1);

    // If user runs out of Quant Credits, fallback fails closed with 402 OUT_OF_CREDITS.
    failQuantVllm = false;
    availableCredits = 0;
    await expect(
      engine.chatCompletion({
        ownerId: 'alice',
        model: 'gemini-3.8-flash',
        messages: [{ role: 'user', content: 'zero credits' }],
      }),
    ).rejects.toMatchObject({ statusCode: 402, code: 'OUT_OF_CREDITS' });
  });
});

describe('QuantRouter HTTP server — live OpenAI proxy, secret redaction, failover & Quant Credits headers', () => {
  let app: QuantRouterServerInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('serves /health, /v1/models, /v1/pool/accounts (redacted), /v1/pool/status, /v1/chat/completions & /mcp', async () => {
    const primarySecret = 'AIzaSy-TOP-SECRET-GEMINI-KEY-99887766';
    const backupSecret = 'gsk-TOP-SECRET-GROQ-KEY-55443322';
    let rateLimitPrimary = false;
    let rateLimitBackup = false;
    let settledCount = 0;

    const transport: UpstreamTransport = {
      async send(input) {
        if (input.accountId === 'acct-gem-1' && rateLimitPrimary) {
          return { status: 429, errorMessage: '429 rate limited' };
        }
        if (input.accountId === 'acct-groq-1' && rateLimitBackup) {
          return { status: 429, errorMessage: '429 backup rate limited' };
        }
        return {
          status: 200,
          content: `reply via ${input.provider} (${input.accountId})`,
          usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 },
        };
      },
    };

    const usageGate: UsageGateFallbackPort = {
      reserve: ({ estimatedCredits }) => ({ reservationId: 'res_http_1', estimatedCredits }),
      settle: () => {
        settledCount++;
      },
      release: () => undefined,
    };

    app = createQuantRouterServer({
      transport,
      usageGate,
      vaultOptions: { masterKey: 'test-vault-master-key-quant-router-2026' },
    });
    const { url } = await app.listen(0);

    // 1. GET /health
    const healthRes = await fetch(`${url}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { status: string; service: string };
    expect(health.status).toBe('ok');
    expect(health.service).toBe('quant-router');

    // 2. GET /v1/models
    const modelsRes = await fetch(`${url}/v1/models`);
    expect(modelsRes.status).toBe(200);
    const models = (await modelsRes.json()) as { object: string; data: Array<{ id: string }> };
    expect(models.object).toBe('list');
    expect(models.data.some((m) => m.id === 'quant/auto-fast')).toBe(true);
    expect(models.data.some((m) => m.id === 'gemini-3.8-flash')).toBe(true);
    expect(models.data.some((m) => m.id === 'claude-opus')).toBe(true);

    // 3. POST /v1/pool/accounts — register 2 BYO accounts, verify ZERO plaintext secrets echoed.
    const reg1 = await fetch(`${url}/v1/pool/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: 'acct-gem-1',
        ownerId: 'founder',
        provider: 'gemini',
        secret: primarySecret,
        priority: 1,
      }),
    });
    expect(reg1.status).toBe(201);
    const reg1Raw = await reg1.text();
    expect(reg1Raw).not.toContain(primarySecret);
    expect(reg1Raw).toContain('AIz...7766');

    const reg2 = await fetch(`${url}/v1/pool/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: 'acct-groq-1',
        ownerId: 'founder',
        provider: 'groq',
        secret: backupSecret,
        priority: 2,
      }),
    });
    expect(reg2.status).toBe(201);
    expect(await reg2.text()).not.toContain(backupSecret);

    // 4. POST /v1/chat/completions — normal BYO routing.
    const chat1 = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-quant-owner-id': 'founder',
      },
      body: JSON.stringify({
        model: 'quant/auto-fast',
        messages: [{ role: 'user', content: 'hello quant' }],
      }),
    });
    expect(chat1.status).toBe(200);
    expect(chat1.headers.get('x-quant-provider')).toBe('gemini');
    expect(chat1.headers.get('x-quant-account-id')).toBe('acct-gem-1');
    expect(chat1.headers.get('x-quant-billing-mode')).toBe('byo');
    const chat1Body = (await chat1.json()) as {
      object: string;
      choices: Array<{ message: { content: string } }>;
    };
    expect(chat1Body.object).toBe('chat.completion');
    expect(chat1Body.choices[0]?.message.content).toContain('acct-gem-1');

    // 5. Primary hits 429 -> instant HTTP failover to backup Groq BYO account!
    rateLimitPrimary = true;
    const chat2 = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-quant-owner-id': 'founder',
      },
      body: JSON.stringify({
        model: 'quant/auto-fast',
        messages: [{ role: 'user', content: 'failover test' }],
      }),
    });
    expect(chat2.status).toBe(200);
    expect(chat2.headers.get('x-quant-provider')).toBe('groq');
    expect(chat2.headers.get('x-quant-account-id')).toBe('acct-groq-1');
    expect(chat2.headers.get('x-quant-billing-mode')).toBe('byo');
    expect(chat2.headers.get('x-quant-failover-attempts')).toBe('1');

    // 6. Backup also hits 429 -> transparent fallback to Quant Credits!
    rateLimitBackup = true;
    const chat3 = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-quant-owner-id': 'founder',
      },
      body: JSON.stringify({
        model: 'quant/auto-fast',
        messages: [{ role: 'user', content: 'quant credits fallback' }],
      }),
    });
    expect(chat3.status).toBe(200);
    expect(chat3.headers.get('x-quant-provider')).toBe('quant-vllm');
    expect(chat3.headers.get('x-quant-account-id')).toBe('quant-credits-pool');
    expect(chat3.headers.get('x-quant-billing-mode')).toBe('quant-credits');
    expect(settledCount).toBe(1);

    // 7. GET /v1/pool/status — redacted account health, cooldowns, counts, ZERO leaked secrets!
    const statusRes = await fetch(`${url}/v1/pool/status?ownerId=founder`);
    expect(statusRes.status).toBe(200);
    const statusRaw = await statusRes.text();
    expect(statusRaw).not.toContain(primarySecret);
    expect(statusRaw).not.toContain(backupSecret);
    const statusJson = JSON.parse(statusRaw) as {
      summary: { total: number; cooldown: number };
      accounts: Array<{ accountId: string; health: string; totalRequests: number }>;
    };
    expect(statusJson.summary.total).toBe(2);
    expect(statusJson.summary.cooldown).toBe(2);
    expect(statusJson.accounts.find((a) => a.accountId === 'acct-gem-1')?.totalRequests).toBe(2);

    // 8. GET /mcp — typed MCP tool descriptors.
    const mcpRes = await fetch(`${url}/mcp`);
    expect(mcpRes.status).toBe(200);
    const mcpBody = (await mcpRes.json()) as {
      service: string;
      tools: Array<{ name: string; category: string }>;
    };
    expect(mcpBody.service).toBe('quant-router');
    expect(mcpBody.tools.some((t) => t.name === 'quant_router_chat_completion')).toBe(true);
    expect(mcpBody.tools.some((t) => t.name === 'quant_router_pool_status')).toBe(true);
  });
});
