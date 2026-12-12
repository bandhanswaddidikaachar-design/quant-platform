/**
 * QuantOS /v1 translation contract — canonical types.
 *
 * Oracle: `deepseek-ai/deepseek-recipe@935817c66f` converts Messages /
 * Chat Completions / Responses requests into one `Conversation`, then renders
 * DeepSeek V4/V4.1 prompts (thinking mode, reasoning_effort, temperature,
 * top_p, output limits, client tool calls, Chat Completions prefix
 * continuation, images). SPEC section 4.1 (error envelope) and section 4.3
 * (types) are implemented here. If the upstream oracle disagrees, upstream
 * wins and this file (and its fixtures) are corrected.
 */

import type { SafeError } from './errors.js';

/** The three caller-facing wire dialects bridged by QuantPlatform `/v1`. */
export type Dialect = 'messages' | 'chat_completions' | 'responses';

/** Canonical conversation roles. System/developer are folded into `systemPrompt`. */
export type Role = 'user' | 'assistant' | 'tool';

/** Thinking / reasoning depth advertised by the caller. */
export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high';

/** Materialised reasoning effort persisted on a turn or conversation. */
export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high';

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** JSON-schema-ish tool parameter description (opaque on purpose). */
export type JsonSchema = { readonly [key: string]: JsonValue };

export interface TextPart {
  readonly kind: 'text';
  /** Stable id used for deterministic round-trips. */
  readonly id: string;
  readonly text: string;
}

export interface ImagePart {
  readonly kind: 'image';
  readonly id: string;
  /** Data URL (`data:image/png;base64,...`) or remote `https://` URL. */
  readonly url: string;
  readonly mediaType?: string;
}

export interface ToolCallPart {
  readonly kind: 'tool_call';
  readonly id: string;
  readonly toolCallId: string;
  readonly name: string;
  /** Parsed arguments. Adapters default to `{}` when the wire value is unparseable. */
  readonly arguments: JsonValue;
}

export interface ToolResultPart {
  readonly kind: 'tool_result';
  readonly id: string;
  readonly toolCallId: string;
  /** Tool name, when the carrier records it (Messages / Responses retain it). */
  readonly name?: string;
  readonly content: string;
  readonly isError?: boolean;
}

export interface ThinkingPart {
  readonly kind: 'thinking';
  readonly id: string;
  readonly text: string;
  readonly effort?: ReasoningEffort;
}

/**
 * Chat Completions `prefix: true` continuation marker. The seeded assistant
 * text is carried so a later render can re-emit an assistant prefill turn.
 */
export interface PrefixPart {
  readonly kind: 'prefix';
  readonly id: string;
  readonly text: string;
}

export type Part =
  | TextPart
  | ImagePart
  | ToolCallPart
  | ToolResultPart
  | ThinkingPart
  | PrefixPart;

export type PartKind = Part['kind'];

export interface Turn {
  readonly role: Role;
  readonly parts: readonly Part[];
  /** Per-turn reasoning metadata when the carrier attaches it to the turn. */
  readonly reasoningEffort?: ReasoningEffort;
  readonly thinking?: ThinkingLevel;
}

export interface ToolSpec {
  readonly name: string;
  readonly description?: string;
  readonly parameters: JsonSchema;
}

/** Request-level knobs that survive normalization (semantic, not wire shape). */
export interface ConversationParams {
  readonly temperature?: number;
  readonly topP?: number;
  /** Caller-supplied output budget. Omitted means "resolve the default". */
  readonly maxTokens?: number;
  readonly stream?: boolean;
  readonly thinking?: ThinkingLevel;
  readonly reasoningEffort?: ReasoningEffort;
  /** Chat Completions assistant-prefill continuation. */
  readonly prefix?: boolean;
  readonly prefixText?: string;
  readonly toolChoice?: 'auto' | 'none' | 'required' | { readonly name: string };
  readonly stop?: readonly string[];
  readonly responseFormat?: 'text' | 'json_object';
}

export interface ConversationMeta {
  /** Requested dialect recorded on the conversation for render-later calls. */
  readonly dialect: Dialect;
  /** Tool-call ids were deterministic (synthesized) rather than supplied. */
  readonly toolCallIdsSynthesized: boolean;
  /** Part ids were deterministic (synthesized) rather than supplied. */
  readonly partIdsSynthesized: boolean;
  readonly oracleRef: string;
}

export interface Conversation {
  readonly dialect: Dialect;
  /** System / developer instructions joined from the carrier. */
  readonly systemPrompt?: string;
  readonly turns: readonly Turn[];
  readonly tools: readonly ToolSpec[];
  readonly params: ConversationParams;
  readonly meta: ConversationMeta;
}

export interface NormalizeInput {
  readonly dialect: string;
  /** Raw caller body, parsed or still a JSON string. */
  readonly payload: unknown;
  /** Optional context window override (tokens) for budget resolution. */
  readonly contextLimit?: number;
}

export interface NormalizeSuccess {
  readonly ok: true;
  readonly conversation: Conversation;
  /** Estimated prompt tokens (deterministic heuristic, never a network call). */
  readonly promptTokens: number;
  /** Resolved output budget (`maxTokens` defaulted to 8192 when unset). */
  readonly maxTokens: number;
  /** SHA-256 over the canonical semantic form of the conversation. */
  readonly digest: string;
}

export interface NormalizeFailure {
  readonly ok: false;
  readonly error: SafeError;
}

export type NormalizeResult = NormalizeSuccess | NormalizeFailure;

export interface ResolveMaxTokensInput {
  readonly promptTokens: number;
  readonly requestedMaxTokens?: number;
  readonly contextLimit: number;
}

export type ResolveMaxTokensResult =
  | { readonly ok: true; readonly maxTokens: number; readonly defaulted: boolean }
  | { readonly ok: false; readonly error: SafeError };

export type LicenseClass = 'permissive-oss' | 'restricted-model' | 'self-hosted';

/**
 * Bifrost alias -> route table entry. The `virtualKeyId` is the ONLY credential
 * the gateway may reference — never a raw provider key.
 */
export interface BifrostRoute {
  readonly alias: string;
  readonly provider: string;
  readonly upstreamModel: string;
  readonly virtualKeyId: string;
  readonly region: string;
  readonly licenseClass: LicenseClass;
  readonly digest?: string;
  readonly fallbacks?: readonly string[];
}

interface BifrostRequestBase {
  readonly route: BifrostRoute;
  /** Selected dialect / rendering target. */
  readonly dialect: Dialect;
  /** Provider endpoint selected by the dialect. */
  readonly endpoint: string;
  /** Bifrost virtual key identifier (not a secret). */
  readonly virtualKeyId: string;
  /** Region pin forwarded to Bifrost. */
  readonly region: string;
  /** Resolved output budget (`maxTokens` for messages/chat, `max_output_tokens` for responses). */
  readonly maxTokens: number;
  readonly stream: boolean;
  /** Bifrost headers required for routing; contains NO credentials. */
  readonly headers: {
    readonly 'x-bf-vk': string;
    readonly 'x-bf-region': string;
  };
}

export interface RenderedBifrostRequest extends BifrostRequestBase {
  readonly kind: 'rendered';
  readonly body: unknown;
}

export interface RawBifrostRequest extends BifrostRequestBase {
  readonly kind: 'raw';
  /** Provider-native prompt string, only when no dialect is selected. */
  readonly body: string;
}

/** Payload handed to the Bifrost router (pure data: zero secrets). */
export type BifrostRequest = RenderedBifrostRequest | RawBifrostRequest;
