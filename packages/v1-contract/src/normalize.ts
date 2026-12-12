/**
 * QuantOS /v1 normalization — the `deepseek-recipe@935817c66f` oracle behavior
 * expressed in deterministic TypeScript.
 *
 * Guarantees:
 *  - `normalizePayload` is TOTAL: it never throws, on any input. Malformed input
 *    yields a typed `SafeError` (`INVALID_DIALECT`, `UNSUPPORTED_PART`,
 *    `CONTEXT_OVERFLOW`, `INVALID_REQUEST`).
 *  - Token estimation is byte-deterministic (no tokenizer download, no
 *    network, no model). CI is fully offline.
 *  - Conversation digests are SHA-256 over a canonical, key-sorted projection,
 *    so two runs over equal conversations are byte-identical.
 */

import { createHash } from 'node:crypto';
import type {
  Conversation,
  ConversationParams,
  Dialect,
  ImagePart,
  JsonValue,
  NormalizeInput,
  NormalizeResult,
  Part,
  ReasoningEffort,
  ResolveMaxTokensInput,
  ResolveMaxTokensResult,
  Role,
  TextPart,
  ThinkingLevel,
  ThinkingPart,
  ToolCallPart,
  ToolResultPart,
  ToolSpec,
  Turn,
} from './types.js';
import { createSafeError, type ErrorCode, type SafeError, statusFor } from './errors.js';

/** Upstream oracle this package is pinned against. */
export const ORACLE_REF = '935817c66f';

/** Oracle default when the caller does not set `max_tokens`. */
export const DEFAULT_MAX_TOKENS = 8192;

/** Re-exported so adapters can map internal codes to a public HTTP status. */
export { statusFor };

const DEFAULT_CONTEXT_LIMIT = 128_000;

const DIALECTS: readonly Dialect[] = ['messages', 'chat_completions', 'responses'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function isDialect(value: string): value is Dialect {
  return (DIALECTS as readonly string[]).includes(value);
}

function isRole(value: string | undefined): value is Role {
  return value === 'user' || value === 'assistant' || value === 'tool';
}

function parsePayload(payload: unknown): unknown {
  if (typeof payload !== 'string') return payload;
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Deterministic token estimation + digests
// ---------------------------------------------------------------------------

/** UTF-8 byte length of a JS string, computed without any runtime help. */
export function utf8ByteLength(input: string): number {
  let bytes = 0;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // High surrogate: assume a well-formed pair (2 code units -> 4 bytes).
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Estimated tokens for a string. Deterministic across platforms and Node
 * versions: `ceil(utf8Bytes / 4)` plus a 1-token terminator. This is a budget
 * heuristic, NOT a tokenizer; it never downloads or runs a model.
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 1;
  return Math.ceil(utf8ByteLength(text) / 4) + 1;
}

function partToText(part: Part): string {
  switch (part.kind) {
    case 'text':
    case 'thinking':
    case 'prefix':
      return part.text;
    case 'image':
      return 'image';
    case 'tool_call':
      return JSON.stringify(part.arguments ?? {});
    case 'tool_result':
      return part.content;
    default:
      return '';
  }
}

/** Deterministic estimate of prompt tokens for a normalized conversation. */
export function estimateConversationTokens(conversation: Conversation): number {
  let tokens = 0;
  if (conversation.systemPrompt !== undefined && conversation.systemPrompt.length > 0) {
    tokens += estimateTokens(conversation.systemPrompt) + 4;
  }
  for (const turn of conversation.turns) {
    tokens += 4;
    for (const part of turn.parts) tokens += estimateTokens(partToText(part));
  }
  for (const tool of conversation.tools) {
    tokens += 8 + estimateTokens(JSON.stringify(tool.parameters ?? {}));
    if (tool.description) tokens += estimateTokens(tool.description);
  }
  if (tokens === 0) tokens = 1;
  return tokens;
}

function canonicalStringify(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalStringify(entry)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const entries = keys.map(
      (key) => `${JSON.stringify(key)}:${canonicalStringify(record[key])}`,
    );
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

interface SemanticPart {
  readonly kind: Part['kind'];
  readonly text?: string;
  readonly url?: string;
  readonly mediaType?: string;
  readonly name?: string;
  readonly toolCallId?: string;
  readonly arguments?: JsonValue;
  readonly isError?: boolean;
  readonly effort?: ReasoningEffort;
}

function semanticPart(part: Part): SemanticPart {
  switch (part.kind) {
    case 'text':
      return { kind: 'text', text: part.text };
    case 'thinking':
      return {
        kind: 'thinking',
        text: part.text,
        ...(part.effort === undefined ? {} : { effort: part.effort }),
      };
    case 'prefix':
      return { kind: 'prefix', text: part.text };
    case 'image':
      return {
        kind: 'image',
        url: part.url,
        ...(part.mediaType === undefined ? {} : { mediaType: part.mediaType }),
      };
    case 'tool_call':
      return {
        kind: 'tool_call',
        name: part.name,
        toolCallId: part.toolCallId,
        arguments: part.arguments,
      };
    case 'tool_result':
      return {
        kind: 'tool_result',
        toolCallId: part.toolCallId,
        text: part.content,
        ...(part.name === undefined ? {} : { name: part.name }),
        ...(part.isError === undefined ? {} : { isError: part.isError }),
      };
    default:
      return { kind: 'text', text: '' };
  }
}

/**
 * Canonical semantic projection used for digests. Deliberately excludes wire
 * carrier shape (e.g. system-as-array vs system-as-string) and synthesized
 * ids, so cross-dialect round-trips compare equal when their meaning matches.
 */
export function semanticProjection(conversation: Conversation): unknown {
  return {
    systemPrompt: conversation.systemPrompt ?? null,
    turns: conversation.turns.map((turn) => ({
      role: turn.role,
      parts: turn.parts.map((part) => semanticPart(part)),
    })),
    tools: conversation.tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? null,
      parameters: tool.parameters,
    })),
    params: {
      temperature: conversation.params.temperature ?? null,
      topP: conversation.params.topP ?? null,
      maxTokens: conversation.params.maxTokens ?? null,
      stream: conversation.params.stream ?? null,
      thinking: conversation.params.thinking ?? null,
      reasoningEffort: conversation.params.reasoningEffort ?? null,
      prefix: conversation.params.prefix ?? null,
      prefixText: conversation.params.prefixText ?? null,
      toolChoice: conversation.params.toolChoice ?? null,
      stop: conversation.params.stop ?? null,
      responseFormat: conversation.params.responseFormat ?? null,
    },
  };
}

/** SHA-256 digest over the canonical semantic projection. */
export function conversationDigest(conversation: Conversation): string {
  return createHash('sha256')
    .update(canonicalStringify(semanticProjection(conversation)))
    .digest('hex');
}

// ---------------------------------------------------------------------------
// Budget resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the output budget (oracle `resolve_max_tokens`):
 *  - unset `max_tokens` defaults to 8192;
 *  - `promptTokens + maxTokens > contextLimit` -> CONTEXT_OVERFLOW error;
 *  - the exact boundary `promptTokens + maxTokens === contextLimit` is allowed.
 */
export function resolveMaxTokens(input: ResolveMaxTokensInput): ResolveMaxTokensResult {
  const promptTokens = Number.isFinite(input.promptTokens)
    ? Math.max(0, Math.trunc(input.promptTokens))
    : 0;
  const contextLimit = Number.isFinite(input.contextLimit)
    ? Math.max(1, Math.trunc(input.contextLimit))
    : DEFAULT_CONTEXT_LIMIT;
  const defaulted = input.requestedMaxTokens === undefined;
  const requested = defaulted
    ? DEFAULT_MAX_TOKENS
    : Math.trunc(input.requestedMaxTokens as number);

  if (!Number.isFinite(requested) || requested < 1) {
    return { ok: false, error: createSafeError('INVALID_REQUEST', 'resolve_max_tokens') };
  }
  if (promptTokens + requested > contextLimit) {
    return { ok: false, error: createSafeError('CONTEXT_OVERFLOW', 'resolve_max_tokens') };
  }
  return { ok: true, maxTokens: requested, defaulted };
}

// ---------------------------------------------------------------------------
// Shared adapter helpers
// ---------------------------------------------------------------------------

class IdFactory {
  private partSeq = 0;
  private toolSeq = 0;
  partIdsSynthesized = false;
  toolCallIdsSynthesized = false;

  nextPartId(): string {
    this.partIdsSynthesized = true;
    const id = `p_${this.partSeq}`;
    this.partSeq += 1;
    return id;
  }

  nextToolCallId(): string {
    this.toolCallIdsSynthesized = true;
    const id = `toolu_${this.toolSeq}`;
    this.toolSeq += 1;
    return id;
  }
}

function parseArguments(raw: unknown): JsonValue {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as JsonValue;
    } catch {
      return {};
    }
  }
  if (raw === null || raw === undefined) return {};
  if (typeof raw === 'object') return raw as JsonValue;
  return {};
}

function toJsonSchema(raw: unknown): ToolSpec['parameters'] {
  if (isRecord(raw)) return raw as unknown as ToolSpec['parameters'];
  return {};
}

function normalizeThinking(value: unknown): ThinkingLevel | undefined {
  if (typeof value === 'string') {
    if (value === 'off' || value === 'low' || value === 'medium' || value === 'high') {
      return value;
    }
    if (value === 'disabled') return 'off';
    return undefined;
  }
  if (isRecord(value)) {
    const type = asString(value['type']);
    if (type === 'enabled' || type === 'auto') return 'medium';
    if (type === 'disabled') return 'off';
    if (type === 'off' || type === 'low' || type === 'medium' || type === 'high') return type;
  }
  return undefined;
}

function normalizeEffort(value: unknown): ReasoningEffort | undefined {
  if (typeof value !== 'string') return undefined;
  if (value === 'minimal' || value === 'low' || value === 'medium' || value === 'high') {
    return value;
  }
  if (value === 'off' || value === 'none') return 'minimal';
  return undefined;
}

function toImage(url: unknown, declaredMediaType: unknown, ids: IdFactory): ImagePart {
  const rawUrl = asString(url) ?? '';
  let mediaType = asString(declaredMediaType) ?? '';
  if (rawUrl.startsWith('data:')) {
    const comma = rawUrl.indexOf(',');
    const meta = rawUrl.slice(5, comma === -1 ? rawUrl.length : comma);
    const declared = meta.split(';')[0] ?? '';
    if (!mediaType) mediaType = declared;
  }
  return {
    kind: 'image',
    id: ids.nextPartId(),
    url: rawUrl,
    ...(mediaType ? { mediaType } : {}),
  };
}

function makeTextPart(text: unknown, ids: IdFactory): TextPart {
  return { kind: 'text', id: ids.nextPartId(), text: asString(text) ?? '' };
}

function makeThinkingPart(text: unknown, ids: IdFactory): ThinkingPart {
  return {
    kind: 'thinking',
    id: ids.nextPartId(),
    text: asString(text) ?? '',
  };
}

function makeToolCallPart(
  toolCallId: unknown,
  name: unknown,
  args: unknown,
  ids: IdFactory,
): ToolCallPart {
  return {
    kind: 'tool_call',
    id: ids.nextPartId(),
    toolCallId: asString(toolCallId) ?? ids.nextToolCallId(),
    name: asString(name) ?? '',
    arguments: parseArguments(args),
  };
}

function makeToolResultPart(
  toolCallId: unknown,
  name: unknown,
  content: unknown,
  isError: unknown,
  ids: IdFactory,
): ToolResultPart {
  const resultName = asString(name);
  return {
    kind: 'tool_result',
    id: ids.nextPartId(),
    toolCallId: asString(toolCallId) ?? '',
    ...(resultName === undefined ? {} : { name: resultName }),
    content: asString(content) ?? '',
    ...(typeof isError === 'boolean' ? { isError } : {}),
  };
}

function optionalDescription(value: unknown): { description?: string } {
  const description = asString(value);
  return description === undefined ? {} : { description };
}

function asToolList(raw: unknown, dialect: 'messages' | 'chat' | 'responses'): ToolSpec[] {
  const tools: ToolSpec[] = [];
  for (const entry of asArray(raw)) {
    if (!isRecord(entry)) continue;
    if (dialect === 'chat') {
      const fn = entry['function'];
      if (!isRecord(fn)) continue;
      tools.push({
        name: asString(fn['name']) ?? '',
        ...optionalDescription(fn['description']),
        parameters: toJsonSchema(fn['parameters']),
      });
    } else if (dialect === 'messages') {
      tools.push({
        name: asString(entry['name']) ?? '',
        ...optionalDescription(entry['description']),
        parameters: toJsonSchema(entry['input_schema']),
      });
    } else if (entry['type'] === 'function' || asString(entry['name']) !== undefined) {
      tools.push({
        name: asString(entry['name']) ?? '',
        ...optionalDescription(entry['description']),
        parameters: toJsonSchema(entry['parameters']),
      });
    }
  }
  return tools;
}

function readParams(body: Record<string, unknown>, dialect: Dialect): ConversationParams {
  const temperature = asNumber(body['temperature']);
  const topP = asNumber(body['top_p'] ?? body['topP']);
  const stream = asBoolean(body['stream']);
  const stopRaw = body['stop'];
  const stop = Array.isArray(stopRaw)
    ? stopRaw.filter((entry): entry is string => typeof entry === 'string')
    : typeof stopRaw === 'string'
      ? [stopRaw]
      : undefined;

  const toolChoiceRaw = body['tool_choice'];
  let toolChoice: ConversationParams['toolChoice'];
  if (toolChoiceRaw === 'auto' || toolChoiceRaw === 'none' || toolChoiceRaw === 'required') {
    toolChoice = toolChoiceRaw;
  } else if (isRecord(toolChoiceRaw)) {
    const fn = toolChoiceRaw['function'];
    const name = isRecord(fn) ? asString(fn['name']) : asString(toolChoiceRaw['name']);
    if (name !== undefined) toolChoice = { name };
  }

  const responseFormatRaw = body['response_format'];
  const responseFormat: ConversationParams['responseFormat'] =
    isRecord(responseFormatRaw) && responseFormatRaw['type'] === 'json_object'
      ? 'json_object'
      : undefined;

  const common = {
    ...(temperature === undefined ? {} : { temperature }),
    ...(topP === undefined ? {} : { topP }),
    ...(stream === undefined ? {} : { stream }),
    ...(stop === undefined || stop.length === 0 ? {} : { stop }),
    ...(toolChoice === undefined ? {} : { toolChoice }),
    ...(responseFormat === undefined ? {} : { responseFormat }),
  };

  if (dialect === 'messages') {
    const maxTokens = asNumber(body['max_tokens']);
    const thinking = normalizeThinking(body['thinking']);
    const effort = normalizeEffort(body['reasoning_effort']);
    return {
      ...common,
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(thinking === undefined ? {} : { thinking }),
      ...(effort === undefined ? {} : { reasoningEffort: effort }),
    };
  }
  if (dialect === 'chat_completions') {
    const maxTokens = asNumber(body['max_tokens']);
    const effort = normalizeEffort(body['reasoning_effort']);
    const prefix = asBoolean(body['prefix']);
    const prefixText = asString(body['prefix_text']);
    return {
      ...common,
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(effort === undefined ? {} : { reasoningEffort: effort }),
      ...(prefix === undefined ? {} : { prefix }),
      ...(prefixText === undefined ? {} : { prefixText }),
    };
  }
  const maxTokens = asNumber(body['max_output_tokens'] ?? body['max_tokens']);
  const reasoning = isRecord(body['reasoning']) ? body['reasoning'] : undefined;
  const effort = normalizeEffort(
    (reasoning === undefined ? undefined : reasoning['effort']) ?? body['reasoning_effort'],
  );
  return {
    ...common,
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(effort === undefined ? {} : { reasoningEffort: effort }),
  };
}

interface ParsedConversation {
  readonly systemPrompt?: string;
  readonly turns: readonly Turn[];
  readonly tools: readonly ToolSpec[];
  readonly params: ConversationParams;
  readonly ids: IdFactory;
}

type ParseOutcome =
  | { readonly ok: true; readonly parsed: ParsedConversation }
  | { readonly ok: false; readonly error: SafeError };

function failOutcome(code: ErrorCode, requestId: string): ParseOutcome {
  return { ok: false, error: createSafeError(code, requestId) };
}

// ---------------------------------------------------------------------------
// Messages adapter (Anthropic-style content blocks)
// ---------------------------------------------------------------------------

function messagesContentParts(
  content: unknown,
  ids: IdFactory,
  requestId: string,
): Part[] | SafeError {
  const parts: Part[] = [];
  if (typeof content === 'string') {
    parts.push(makeTextPart(content, ids));
    return parts;
  }
  if (!Array.isArray(content)) {
    if (isRecord(content)) return createSafeError('UNSUPPORTED_PART', requestId);
    return parts;
  }
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(makeTextPart(block, ids));
      continue;
    }
    if (!isRecord(block)) return createSafeError('UNSUPPORTED_PART', requestId);
    const type = asString(block['type']);
    if (type === 'text') {
      parts.push(makeTextPart(block['text'], ids));
    } else if (type === 'image') {
      const source = block['source'];
      if (typeof source === 'string') {
        parts.push(toImage(source, block['media_type'], ids));
      } else if (isRecord(source)) {
        const data = asString(source['data']);
        const url = asString(source['url']);
        const mediaType = asString(source['media_type']);
        if (url !== undefined) {
          parts.push(toImage(url, mediaType, ids));
        } else if (data !== undefined) {
          parts.push(toImage(`data:${mediaType ?? 'image/png'};base64,${data}`, mediaType, ids));
        } else {
          return createSafeError('UNSUPPORTED_PART', requestId);
        }
      } else {
        return createSafeError('UNSUPPORTED_PART', requestId);
      }
    } else if (type === 'image_url') {
      const imageUrl = block['image_url'];
      if (isRecord(imageUrl)) {
        parts.push(toImage(imageUrl['url'], undefined, ids));
      } else {
        parts.push(toImage(imageUrl, undefined, ids));
      }
    } else if (type === 'tool_use') {
      parts.push(makeToolCallPart(block['id'], block['name'], block['input'], ids));
    } else if (type === 'tool_result') {
      parts.push(
        makeToolResultPart(
          block['tool_use_id'],
          block['name'],
          block['content'],
          block['is_error'],
          ids,
        ),
      );
    } else if (type === 'thinking' || type === 'redacted_thinking') {
      parts.push(makeThinkingPart(block['thinking'] ?? block['text'], ids));
    } else if (type === 'document' || type === 'audio' || type === 'file') {
      return createSafeError('UNSUPPORTED_PART', requestId);
    } else if (asString(block['text']) !== undefined) {
      // Untyped object that still carries text is treated as text.
      parts.push(makeTextPart(block['text'], ids));
    } else {
      return createSafeError('UNSUPPORTED_PART', requestId);
    }
  }
  return parts;
}

function parseMessages(body: Record<string, unknown>, requestId: string): ParseOutcome {
  const rawMessages = body['messages'];
  if (!Array.isArray(rawMessages)) return failOutcome('INVALID_REQUEST', requestId);

  const ids = new IdFactory();
  const turns: Turn[] = [];
  const systemChunks: string[] = [];
  const topLevelSystem = asString(body['system']);
  if (topLevelSystem !== undefined && topLevelSystem.length > 0) systemChunks.push(topLevelSystem);

  for (const raw of rawMessages) {
    if (!isRecord(raw)) return failOutcome('INVALID_REQUEST', requestId);
    const role = asString(raw['role']);

    if (role === 'system' || role === 'developer') {
      if (typeof raw['content'] === 'string') {
        systemChunks.push(raw['content']);
        continue;
      }
      const parsed = messagesContentParts(raw['content'], ids, requestId);
      if (!Array.isArray(parsed)) return { ok: false, error: parsed };
      systemChunks.push(parsed.map(partToText).join('\n'));
      continue;
    }

    if (!isRole(role)) return failOutcome('INVALID_REQUEST', requestId);
    const parsed = messagesContentParts(raw['content'], ids, requestId);
    if (!Array.isArray(parsed)) return { ok: false, error: parsed };
    turns.push({ role, parts: parsed });
  }

  return {
    ok: true,
    parsed: {
      ...(systemChunks.length > 0 ? { systemPrompt: systemChunks.join('\n') } : {}),
      turns: toolResultsAsToolTurns(turns),
      tools: asToolList(body['tools'], 'messages'),
      params: readParams(body, 'messages'),
      ids,
    },
  };
}

/**
 * Anthropic carries `tool_result` blocks inside a `user` turn. When a user turn
 * is nothing but tool results, lift it to a canonical `tool` turn so tool
 * results stay round-trip-stable regardless of carrier.
 */
function toolResultsAsToolTurns(turns: readonly Turn[]): Turn[] {
  return turns.map((turn) => {
    if (turn.role !== 'user' || turn.parts.length === 0) return turn;
    if (!turn.parts.every((part) => part.kind === 'tool_result')) return turn;
    return { role: 'tool', parts: turn.parts };
  });
}

// ---------------------------------------------------------------------------
// Chat Completions adapter
// ---------------------------------------------------------------------------

function chatUserContentParts(
  content: unknown,
  ids: IdFactory,
  requestId: string,
): Part[] | SafeError {
  if (typeof content === 'string') return [makeTextPart(content, ids)];
  if (content === null || content === undefined) return [];
  if (!Array.isArray(content)) return createSafeError('UNSUPPORTED_PART', requestId);
  const parts: Part[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(makeTextPart(block, ids));
      continue;
    }
    if (!isRecord(block)) return createSafeError('UNSUPPORTED_PART', requestId);
    const type = asString(block['type']);
    if (type === 'text') {
      parts.push(makeTextPart(block['text'], ids));
    } else if (type === 'image_url') {
      const imageUrl = block['image_url'];
      if (isRecord(imageUrl)) {
        parts.push(toImage(imageUrl['url'], undefined, ids));
      } else {
        parts.push(toImage(imageUrl, undefined, ids));
      }
    } else if (type === 'input_audio' || type === 'audio' || type === 'file') {
      return createSafeError('UNSUPPORTED_PART', requestId);
    } else if (asString(block['text']) !== undefined) {
      parts.push(makeTextPart(block['text'], ids));
    } else {
      return createSafeError('UNSUPPORTED_PART', requestId);
    }
  }
  return parts;
}

function parseChatCompletions(body: Record<string, unknown>, requestId: string): ParseOutcome {
  const rawMessages = body['messages'];
  if (!Array.isArray(rawMessages)) return failOutcome('INVALID_REQUEST', requestId);

  const ids = new IdFactory();
  const turns: Turn[] = [];
  const systemChunks: string[] = [];
  const params = readParams(body, 'chat_completions');

  for (const raw of rawMessages) {
    if (!isRecord(raw)) return failOutcome('INVALID_REQUEST', requestId);
    const role = asString(raw['role']);

    if (role === 'system' || role === 'developer') {
      const parsed = chatUserContentParts(raw['content'], ids, requestId);
      if (!Array.isArray(parsed)) return { ok: false, error: parsed };
      systemChunks.push(parsed.map(partToText).join('\n'));
      continue;
    }

    if (role === 'user') {
      const parsed = chatUserContentParts(raw['content'], ids, requestId);
      if (!Array.isArray(parsed)) return { ok: false, error: parsed };
      turns.push({ role: 'user', parts: parsed });
      continue;
    }

    if (role === 'assistant') {
      const parts: Part[] = [];
      const reasoning = asString(raw['reasoning_content'] ?? raw['reasoning']);
      if (reasoning !== undefined && reasoning.length > 0) {
        parts.push(makeThinkingPart(reasoning, ids));
      }
      const content = asString(raw['content']);
      if (content !== undefined && content.length > 0) {
        parts.push(makeTextPart(content, ids));
      }
      for (const call of asArray(raw['tool_calls'])) {
        if (!isRecord(call)) return failOutcome('INVALID_REQUEST', requestId);
        const fn = isRecord(call['function']) ? call['function'] : {};
        parts.push(makeToolCallPart(call['id'], fn['name'], fn['arguments'], ids));
      }
      const turnThinking = normalizeThinking(raw['thinking']);
      turns.push({
        role: 'assistant',
        parts,
        ...(turnThinking === undefined ? {} : { thinking: turnThinking }),
      });
      continue;
    }

    if (role === 'tool') {
      turns.push({
        role: 'tool',
        parts: [
          makeToolResultPart(raw['tool_call_id'], raw['name'], raw['content'], raw['is_error'], ids),
        ],
      });
      continue;
    }

    return failOutcome('INVALID_REQUEST', requestId);
  }

  return {
    ok: true,
    parsed: {
      ...(systemChunks.length > 0 ? { systemPrompt: systemChunks.join('\n') } : {}),
      turns,
      tools: asToolList(body['tools'], 'chat'),
      params,
      ids,
    },
  };
}

// ---------------------------------------------------------------------------
// Responses adapter
// ---------------------------------------------------------------------------

function responsesContentParts(
  content: unknown,
  ids: IdFactory,
  requestId: string,
): Part[] | SafeError {
  if (typeof content === 'string') return [makeTextPart(content, ids)];
  if (!Array.isArray(content)) return [];
  const parts: Part[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(makeTextPart(block, ids));
      continue;
    }
    if (!isRecord(block)) return createSafeError('UNSUPPORTED_PART', requestId);
    const type = asString(block['type']);
    if (type === 'input_text' || type === 'output_text' || type === 'text') {
      parts.push(makeTextPart(block['text'], ids));
    } else if (type === 'input_image') {
      parts.push(toImage(block['image_url'] ?? block['url'], undefined, ids));
    } else if (type === 'input_audio' || type === 'input_file' || type === 'file') {
      return createSafeError('UNSUPPORTED_PART', requestId);
    } else if (asString(block['text']) !== undefined) {
      parts.push(makeTextPart(block['text'], ids));
    } else {
      return createSafeError('UNSUPPORTED_PART', requestId);
    }
  }
  return parts;
}

function parseResponses(body: Record<string, unknown>, requestId: string): ParseOutcome {
  const rawInput = body['input'];
  const ids = new IdFactory();
  const turns: Turn[] = [];
  const params = readParams(body, 'responses');
  const instructions = asString(body['instructions']);
  const systemChunks: string[] = [];
  if (instructions !== undefined && instructions.length > 0) systemChunks.push(instructions);

  if (typeof rawInput === 'string') {
    turns.push({ role: 'user', parts: [makeTextPart(rawInput, ids)] });
  } else if (Array.isArray(rawInput)) {
    const nameByCallId = new Map<string, string>();
    for (const item of rawInput) {
      if (!isRecord(item)) return failOutcome('INVALID_REQUEST', requestId);
      const type = asString(item['type']);
      const role = asString(item['role']);

      if (type === 'function_call') {
        const callId = asString(item['call_id']) ?? asString(item['id']);
        if (callId === undefined || callId.length === 0) {
          return failOutcome('INVALID_REQUEST', requestId);
        }
        const name = asString(item['name']) ?? '';
        nameByCallId.set(callId, name);
        turns.push({ role: 'assistant', parts: [makeToolCallPart(callId, name, item['arguments'], ids)] });
      } else if (type === 'function_call_output') {
        const callId = asString(item['call_id']) ?? asString(item['id']);
        if (callId === undefined || callId.length === 0) {
          return failOutcome('INVALID_REQUEST', requestId);
        }
        turns.push({
          role: 'tool',
          parts: [makeToolResultPart(callId, nameByCallId.get(callId), item['output'], undefined, ids)],
        });
      } else if (role === 'system' || role === 'developer') {
        const parsed = responsesContentParts(item['content'], ids, requestId);
        if (!Array.isArray(parsed)) return { ok: false, error: parsed };
        const text = parsed.map(partToText).join('\n');
        if (text.length > 0) systemChunks.push(text);
      } else if (role === 'user' || role === 'assistant') {
        const parsed = responsesContentParts(item['content'], ids, requestId);
        if (!Array.isArray(parsed)) return { ok: false, error: parsed };
        turns.push({ role, parts: parsed });
      } else if (isRecord(item['message'])) {
        const parsed = responsesContentParts(item['message'], ids, requestId);
        if (!Array.isArray(parsed)) return { ok: false, error: parsed };
        turns.push({ role: 'user', parts: parsed });
      } else {
        return failOutcome('INVALID_REQUEST', requestId);
      }
    }
  } else if (rawInput !== undefined && rawInput !== null) {
    return failOutcome('INVALID_REQUEST', requestId);
  }

  return {
    ok: true,
    parsed: {
      ...(systemChunks.length > 0 ? { systemPrompt: systemChunks.join('\n') } : {}),
      turns,
      tools: asToolList(body['tools'], 'responses'),
      params,
      ids,
    },
  };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

function inferContextLimit(dialect: Dialect): number {
  return dialect === 'messages' ? 200_000 : DEFAULT_CONTEXT_LIMIT;
}

/**
 * Normalize any of the three dialects into a canonical `Conversation`.
 * Total: every failure path is a typed `SafeError`; this function never throws.
 */
export function normalizePayload(input: NormalizeInput): NormalizeResult {
  const requestId = `norm_${ORACLE_REF}`;
  try {
    const dialectRaw = typeof input.dialect === 'string' ? input.dialect : '';
    if (!isDialect(dialectRaw)) {
      return { ok: false, error: createSafeError('INVALID_DIALECT', requestId) };
    }
    const body = parsePayload(input.payload);
    if (!isRecord(body)) {
      return { ok: false, error: createSafeError('INVALID_REQUEST', requestId) };
    }

    const outcome: ParseOutcome =
      dialectRaw === 'messages'
        ? parseMessages(body, requestId)
        : dialectRaw === 'chat_completions'
          ? parseChatCompletions(body, requestId)
          : parseResponses(body, requestId);

    if (!outcome.ok) return { ok: false, error: outcome.error };
    const { parsed } = outcome;

    const conversation: Conversation = {
      dialect: dialectRaw,
      ...(parsed.systemPrompt === undefined ? {} : { systemPrompt: parsed.systemPrompt }),
      turns: parsed.turns,
      tools: parsed.tools,
      params: parsed.params,
      meta: {
        dialect: dialectRaw,
        toolCallIdsSynthesized: parsed.ids.toolCallIdsSynthesized,
        partIdsSynthesized: parsed.ids.partIdsSynthesized,
        oracleRef: ORACLE_REF,
      },
    };

    const promptTokens = estimateConversationTokens(conversation);
    const contextLimit = input.contextLimit ?? inferContextLimit(dialectRaw);
    const resolved = resolveMaxTokens({
      promptTokens,
      ...(parsed.params.maxTokens === undefined
        ? {}
        : { requestedMaxTokens: parsed.params.maxTokens }),
      contextLimit,
    });
    if (!resolved.ok) return { ok: false, error: resolved.error };

    return {
      ok: true,
      conversation,
      promptTokens,
      maxTokens: resolved.maxTokens,
      digest: conversationDigest(conversation),
    };
  } catch {
    // Defensive: adapters should not throw, but the contract is total.
    return { ok: false, error: createSafeError('INVALID_REQUEST', requestId) };
  }
}