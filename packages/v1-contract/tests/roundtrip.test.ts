import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  conversationDigest,
  normalizePayload,
  redactVendorError,
  renderToDialect,
  toBifrostRequest,
  type BifrostRoute,
  type Conversation,
  type Dialect,
  type NormalizeInput,
} from '../src/index.js';

interface FixtureFile {
  readonly oracleRef: string;
  readonly normalize: NormalizeInput;
}

const FIXTURES_DIR = path.resolve(import.meta.dirname, '..', 'fixtures');
const CONTEXT_LIMIT = 64_000;

/** Fixtures whose every semantic part survives conversion to any dialect. */
const LOSSLESS_ACROSS_DIALECTS = new Set(['messages/basic.json', 'chat/basic.json']);

const ALL_FIXTURES: readonly { readonly rel: string; readonly dialect: Dialect }[] = [
  { rel: 'messages/basic.json', dialect: 'messages' },
  { rel: 'messages/tools-thinking.json', dialect: 'messages' },
  { rel: 'chat/basic.json', dialect: 'chat_completions' },
  { rel: 'chat/prefix-image.json', dialect: 'chat_completions' },
  { rel: 'responses/basic.json', dialect: 'responses' },
  { rel: 'responses/tools.json', dialect: 'responses' },
];

const DIALECTS: readonly Dialect[] = ['messages', 'chat_completions', 'responses'];

function loadFixture(rel: string): FixtureFile {
  return JSON.parse(readFileSync(path.join(FIXTURES_DIR, rel), 'utf8')) as FixtureFile;
}

function normalizedConversation(rel: string): Conversation {
  const fixture = loadFixture(rel);
  const result = normalizePayload({ ...fixture.normalize, contextLimit: CONTEXT_LIMIT });
  if (!result.ok) throw new Error(`${rel} failed to normalize: ${result.error.code}`);
  return result.conversation;
}

const ROUTE: BifrostRoute = {
  alias: 'quant-fast',
  provider: 'deepseek',
  upstreamModel: 'deepseek-v4.1',
  virtualKeyId: 'vk_quant_fast_0001',
  region: 'ap-south-1',
  licenseClass: 'permissive-oss',
  digest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
};

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /Bearer\s+[A-Za-z0-9._-]{8,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bghp_[A-Za-z0-9_]{36,}\b/,
];

describe('normalize -> render -> normalize semantic round-trip', () => {
  it('same-dialect rendering is lossless for every fixture', () => {
    for (const { rel, dialect } of ALL_FIXTURES) {
      const conversation = normalizedConversation(rel);
      const rendered = renderToDialect(conversation, dialect);
      const again = normalizePayload({ dialect, payload: rendered, contextLimit: CONTEXT_LIMIT });
      expect(again.ok, `${rel} re-normalization should succeed`).toBe(true);
      if (!again.ok) continue;
      expect(conversationDigest(again.conversation), `${rel} digest must be stable`).toBe(
        conversationDigest(conversation),
      );
    }
  });

  it('rendering to every dialect yields a normalizable body', () => {
    for (const { rel } of ALL_FIXTURES) {
      const conversation = normalizedConversation(rel);
      for (const target of DIALECTS) {
        const rendered = renderToDialect(conversation, target);
        expect(rendered).toBeTypeOf('object');
        const again = normalizePayload({
          dialect: target,
          payload: rendered,
          contextLimit: CONTEXT_LIMIT,
        });
        expect(again.ok, `${rel} -> ${target} should normalize`).toBe(true);
      }
    }
  });

  it('cross-dialect conversion preserves meaning for lossless fixtures', () => {
    for (const rel of LOSSLESS_ACROSS_DIALECTS) {
      const conversation = normalizedConversation(rel);
      const baseDigest = conversationDigest(conversation);
      for (const target of DIALECTS) {
        const rendered = renderToDialect(conversation, target);
        const again = normalizePayload({
          dialect: target,
          payload: rendered,
          contextLimit: CONTEXT_LIMIT,
        });
        expect(again.ok, `${rel} -> ${target}`).toBe(true);
        if (!again.ok) continue;
        expect(conversationDigest(again.conversation), `${rel} -> ${target} semantic digest`).toBe(
          baseDigest,
        );
      }
    }
  });

  it('is deterministic across runs (identical JSON and digest)', () => {
    for (const { rel } of ALL_FIXTURES) {
      const fixture = loadFixture(rel);
      const input: NormalizeInput = { ...fixture.normalize, contextLimit: CONTEXT_LIMIT };
      const first = normalizePayload(input);
      const second = normalizePayload(input);
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) continue;
      expect(second.conversation).toEqual(first.conversation);
      expect(second.digest).toBe(first.digest);
      expect(second.promptTokens).toBe(first.promptTokens);
    }
  });
});

describe('toBifrostRequest — virtual-key routing, zero secrets', () => {
  it('references only route.virtualKeyId and never a raw credential', () => {
    const conversation = normalizedConversation('chat/basic.json');
    const request = toBifrostRequest(conversation, ROUTE);
    expect(request.virtualKeyId).toBe('vk_quant_fast_0001');
    expect(request.route).toBe(ROUTE);
    expect(request.headers['x-bf-vk']).toBe('vk_quant_fast_0001');
    expect(request.region).toBe('ap-south-1');
    expect(request.endpoint).toBe('/v1/chat/completions');
    expect(request.maxTokens).toBe(512);
  });

  it('passes the secret-pattern scan over the whole request', () => {
    for (const { rel, dialect } of ALL_FIXTURES) {
      const conversation = normalizedConversation(rel);
      const serialized = JSON.stringify(toBifrostRequest(conversation, ROUTE, 8192, dialect));
      for (const pattern of SECRET_PATTERNS) {
        expect(serialized).not.toMatch(pattern);
      }
      expect(serialized).not.toMatch(/apiKey/i);
      expect(serialized).not.toMatch(/"authorization"/i);
    }
  });

  it('routes each dialect to its provider endpoint', () => {
    const conversation = normalizedConversation('messages/basic.json');
    expect(toBifrostRequest(conversation, ROUTE, 8192, 'messages').endpoint).toBe('/v1/messages');
    expect(toBifrostRequest(conversation, ROUTE, 8192, 'chat_completions').endpoint).toBe(
      '/v1/chat/completions',
    );
    expect(toBifrostRequest(conversation, ROUTE, 8192, 'responses').endpoint).toBe(
      '/v1/responses',
    );
  });
});

describe('redactVendorError — vendor bodies and keys never reach clients', () => {
  const FAKE_KEY = 'sk-DUMMY_FIXTURE_NOT_REAL_0123456789';
  const FAKE_BEARER = 'Bearer DUMMY_FIXTURE_NOT_REAL_TOKEN';

  it('classifies a vendor failure and strips its body', () => {
    const redacted = redactVendorError(
      {
        status: 429,
        message: `Rate limit exceeded for key ${FAKE_KEY}`,
        authorization: FAKE_BEARER,
        body: { error: { apiKey: FAKE_KEY } },
        stack: 'at provider.send (/srv/vendor/internal.js:42:7)',
      },
      'req_roundtrip_1',
    );

    expect(Object.keys(redacted).sort()).toEqual(
      ['code', 'message', 'requestId', 'retryable', 'status'].sort(),
    );
    expect(redacted.requestId).toBe('req_roundtrip_1');
    expect(redacted.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(redacted.retryable).toBe(true);

    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain(FAKE_KEY);
    expect(serialized).not.toContain('DUMMY_FIXTURE_NOT_REAL_TOKEN');
    expect(serialized).not.toContain('vendor/internal.js');
    expect(serialized).not.toMatch(/sk-/);
  });

  it('never echoes an api key even when the vendor body is a bare string', () => {
    const redacted = redactVendorError(`401 invalid key ${FAKE_KEY}`, 'req_roundtrip_2');
    expect(JSON.stringify(redacted)).not.toContain(FAKE_KEY);
    expect(redacted.code).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('maps a billing body to TENANT_BUDGET_EXCEEDED without copying it', () => {
    const redacted = redactVendorError(
      { status: 402, message: `Insufficient quota; billing ${FAKE_KEY}` },
      'req_roundtrip_3',
    );
    expect(redacted.code).toBe('TENANT_BUDGET_EXCEEDED');
    expect(redacted.retryable).toBe(false);
    expect(JSON.stringify(redacted)).not.toContain(FAKE_KEY);
  });
});
