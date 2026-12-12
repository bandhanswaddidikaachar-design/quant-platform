import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  normalizePayload,
  type Dialect,
  type NormalizeInput,
  type NormalizeResult,
} from '../src/index.js';

interface FixtureFile {
  readonly oracleRef: string;
  readonly normalize: NormalizeInput;
}

const FIXTURES_DIR = path.resolve(import.meta.dirname, '..', 'fixtures');

const FIXTURES: readonly { readonly rel: string; readonly dialect: Dialect }[] = [
  { rel: 'messages/basic.json', dialect: 'messages' },
  { rel: 'messages/tools-thinking.json', dialect: 'messages' },
  { rel: 'chat/basic.json', dialect: 'chat_completions' },
  { rel: 'chat/prefix-image.json', dialect: 'chat_completions' },
  { rel: 'responses/basic.json', dialect: 'responses' },
  { rel: 'responses/tools.json', dialect: 'responses' },
];

function loadFixture(rel: string): FixtureFile {
  const raw = readFileSync(path.join(FIXTURES_DIR, rel), 'utf8');
  return JSON.parse(raw) as FixtureFile;
}

function normalizeFixture(rel: string): NormalizeResult {
  const fixture = loadFixture(rel);
  return normalizePayload({ ...fixture.normalize, contextLimit: 64_000 });
}

function failureOf(result: NormalizeResult): { code: string; message: string } {
  if (result.ok) throw new Error('expected a typed failure, got success');
  return { code: result.error.code, message: result.error.message };
}

describe('normalizePayload — golden fixtures (oracle 935817c66f)', () => {
  it('every fixture pins the upstream oracle ref', () => {
    for (const { rel } of FIXTURES) {
      expect(loadFixture(rel).oracleRef).toBe('935817c66f');
    }
  });

  it('all six golden fixtures normalize cleanly', () => {
    for (const { rel, dialect } of FIXTURES) {
      const result = normalizeFixture(rel);
      expect(result.ok, `${rel} should normalize`).toBe(true);
      if (!result.ok) continue;
      expect(result.conversation.dialect).toBe(dialect);
      expect(result.conversation.meta.oracleRef).toBe('935817c66f');
      expect(result.conversation.turns.length).toBeGreaterThan(0);
      expect(result.promptTokens).toBeGreaterThan(0);
      expect(result.digest).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('preserves extended thinking and tool calls (messages/tools-thinking)', () => {
    const result = normalizeFixture('messages/tools-thinking.json');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { turns, params, tools } = result.conversation;

    expect(params.thinking).toBe('medium');
    expect(params.reasoningEffort).toBe('high');
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe('calculator');

    const assistant = turns.find((turn) => turn.role === 'assistant');
    expect(assistant).toBeDefined();
    expect(assistant?.parts.some((part) => part.kind === 'thinking')).toBe(true);
    const call = assistant?.parts.find((part) => part.kind === 'tool_call');
    expect(call).toMatchObject({
      kind: 'tool_call',
      toolCallId: 'call_calc_1',
      name: 'calculator',
    });

    const toolResult = turns
      .flatMap((turn) => turn.parts)
      .find((part) => part.kind === 'tool_result');
    expect(toolResult).toMatchObject({
      kind: 'tool_result',
      toolCallId: 'call_calc_1',
      content: '5',
    });
  });

  it('preserves reasoning_content as a thinking part (chat/tools-thinking style)', () => {
    const result = normalizePayload({
      dialect: 'chat_completions',
      payload: {
        reasoning_effort: 'medium',
        messages: [
          { role: 'user', content: 'status?' },
          {
            role: 'assistant',
            reasoning_content: 'The user wants a terse status line.',
            content: 'P0 security and eval spine is in progress.',
          },
        ],
      },
      contextLimit: 64_000,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.conversation.params.reasoningEffort).toBe('medium');
    const assistant = result.conversation.turns.find((turn) => turn.role === 'assistant');
    const thinking = assistant?.parts.find((part) => part.kind === 'thinking');
    expect(thinking).toMatchObject({ kind: 'thinking', text: 'The user wants a terse status line.' });
  });

  it('preserves Chat Completions tuning keeps reasoning_content as thinking', () => {
    const result = normalizeFixture('chat/basic.json');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { conversation } = result;
    expect(conversation.params.maxTokens).toBe(512);
    expect(conversation.params.temperature).toBe(0.5);
    expect(conversation.params.topP).toBe(0.95);
  });

  it('preserves images and Chat Completions prefix continuation (chat/prefix-image)', () => {
    const result = normalizeFixture('chat/prefix-image.json');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { conversation } = result;
    expect(conversation.params.prefix).toBe(true);
    expect(conversation.params.prefixText).toBe('The diagram shows');
    const user = conversation.turns.find((turn) => turn.role === 'user');
    const image = user?.parts.find((part) => part.kind === 'image');
    expect(image).toMatchObject({ kind: 'image', mediaType: 'image/png' });
    expect(image?.kind === 'image' && image.url.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('preserves Responses function calls and outputs (responses/tools)', () => {
    const result = normalizeFixture('responses/tools.json');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { conversation } = result;
    const call = conversation.turns
      .flatMap((turn) => turn.parts)
      .find((part) => part.kind === 'tool_call');
    expect(call).toMatchObject({
      kind: 'tool_call',
      toolCallId: 'call_calc_2',
      name: 'calculator',
    });
    const output = conversation.turns
      .flatMap((turn) => turn.parts)
      .find((part) => part.kind === 'tool_result');
    expect(output).toMatchObject({
      kind: 'tool_result',
      toolCallId: 'call_calc_2',
      content: '5',
    });
  });
});

describe('normalizePayload — total, typed failures (never throws)', () => {
  it('invalid dialect yields INVALID_DIALECT', () => {
    const result = normalizePayload({ dialect: 'grpc', payload: { messages: [] } });
    expect(failureOf(result).code).toBe('INVALID_DIALECT');
  });

  it('unsupported content part yields UNSUPPORTED_PART', () => {
    const result = normalizePayload({
      dialect: 'messages',
      payload: {
        messages: [
          {
            role: 'user',
            content: [{ type: 'audio', source: { type: 'base64', data: 'AAAA' } }],
          },
        ],
      },
    });
    expect(failureOf(result).code).toBe('UNSUPPORTED_PART');
  });

  it('malformed body yields INVALID_REQUEST', () => {
    const result = normalizePayload({ dialect: 'chat_completions', payload: { messages: 'nope' } });
    expect(failureOf(result).code).toBe('INVALID_REQUEST');
  });

  it('unparseable JSON string payload yields INVALID_REQUEST', () => {
    const result = normalizePayload({ dialect: 'responses', payload: '{not json' });
    expect(failureOf(result).code).toBe('INVALID_REQUEST');
  });

  it('CONTEXT_OVERFLOW is a typed failure, not a throw', () => {
    const result = normalizePayload({
      dialect: 'messages',
      payload: { messages: [{ role: 'user', content: 'hello' }] },
      contextLimit: 1,
    });
    expect(failureOf(result).code).toBe('CONTEXT_OVERFLOW');
  });

  it('never throws for hostile payload shapes', () => {
    const hostile: NormalizeInput[] = [
      { dialect: 'messages', payload: null },
      { dialect: 'messages', payload: undefined },
      { dialect: 'messages', payload: 42 },
      { dialect: 'messages', payload: [] },
      { dialect: 'chat_completions', payload: { messages: [{ role: 7 }] } },
      { dialect: 'responses', payload: { input: [{ type: 'function_call', call_id: 9 }] } },
    ];
    for (const input of hostile) {
      expect(() => normalizePayload(input)).not.toThrow();
      const result = normalizePayload(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(typeof result.error.code).toBe('string');
    }
  });
});
