import { describe, expect, it } from 'vitest';
import { DEFAULT_MAX_TOKENS, normalizePayload, resolveMaxTokens } from '../src/index.js';

describe('resolveMaxTokens — deepseek-recipe resolve_max_tokens oracle', () => {
  it('defaults an unset max_tokens to 8192', () => {
    const result = resolveMaxTokens({ promptTokens: 1_000, contextLimit: 128_000 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.maxTokens).toBe(DEFAULT_MAX_TOKENS);
    expect(result.maxTokens).toBe(8192);
    expect(result.defaulted).toBe(true);
  });

  it('preserves an explicit max_tokens under the limit', () => {
    const result = resolveMaxTokens({
      promptTokens: 1_000,
      requestedMaxTokens: 512,
      contextLimit: 128_000,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.maxTokens).toBe(512);
    expect(result.defaulted).toBe(false);
  });

  it('accepts the exact boundary promptTokens + maxTokens === contextLimit', () => {
    const result = resolveMaxTokens({
      promptTokens: 1_000,
      requestedMaxTokens: 8_000,
      contextLimit: 9_000,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.maxTokens).toBe(8_000);
  });

  it('rejects promptTokens + maxTokens > contextLimit with CONTEXT_OVERFLOW', () => {
    const result = resolveMaxTokens({
      promptTokens: 1_000,
      requestedMaxTokens: 8_192,
      contextLimit: 9_000,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CONTEXT_OVERFLOW');
  });

  it('rejects the default budget when it overflows a small context', () => {
    const result = resolveMaxTokens({ promptTokens: 8_000, contextLimit: 16_000 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CONTEXT_OVERFLOW');
  });
});

describe('normalizePayload — budget integration', () => {
  it('defaults max_tokens to 8192 when the carrier omits it', () => {
    const result = normalizePayload({
      dialect: 'messages',
      payload: { messages: [{ role: 'user', content: 'hi' }] },
      contextLimit: 100_000,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.maxTokens).toBe(8192);
  });

  it('carries an explicit max_tokens through and validates it against the limit', () => {
    const payload = {
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 1024,
    };
    const ok = normalizePayload({ dialect: 'messages', payload, contextLimit: 100_000 });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.maxTokens).toBe(1024);

    const overflow = normalizePayload({ dialect: 'messages', payload, contextLimit: 512 });
    expect(overflow.ok).toBe(false);
    if (overflow.ok) return;
    expect(overflow.error.code).toBe('CONTEXT_OVERFLOW');
  });

  it('succeeds exactly at the boundary and fails one token past it', () => {
    const payload = { messages: [{ role: 'user', content: 'boundary probe' }] };
    const probe = normalizePayload({ dialect: 'messages', payload, contextLimit: 100_000 });
    expect(probe.ok).toBe(true);
    if (!probe.ok) return;

    const budgeted = { ...payload, max_tokens: 4096 };
    const exact = normalizePayload({
      dialect: 'messages',
      payload: budgeted,
      contextLimit: probe.promptTokens + 4096,
    });
    expect(exact.ok).toBe(true);
    if (exact.ok) expect(exact.maxTokens).toBe(4096);

    const overflow = normalizePayload({
      dialect: 'messages',
      payload: budgeted,
      contextLimit: probe.promptTokens + 4095,
    });
    expect(overflow.ok).toBe(false);
    if (overflow.ok) return;
    expect(overflow.error.code).toBe('CONTEXT_OVERFLOW');
  });
});
