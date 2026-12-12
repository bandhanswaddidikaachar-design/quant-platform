/**
 * `@quant/v1-contract` — QuantOS `/v1` translation contract.
 *
 * Deterministic normalizer, dialect renderer and Bifrost routing envelope for
 * the Messages, Chat Completions and Responses APIs. Oracle:
 * `deepseek-ai/deepseek-recipe@935817c66f`. Zero runtime dependencies.
 */

export type {
  BifrostRequest,
  BifrostRoute,
  Conversation,
  ConversationMeta,
  ConversationParams,
  Dialect,
  ImagePart,
  JsonSchema,
  JsonValue,
  LicenseClass,
  NormalizeFailure,
  NormalizeInput,
  NormalizeResult,
  NormalizeSuccess,
  Part,
  PartKind,
  PrefixPart,
  RawBifrostRequest,
  ReasoningEffort,
  RenderedBifrostRequest,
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

export type {
  ErrorCode,
  InternalErrorCode,
  PublicErrorCode,
  SafeError,
} from './errors.js';

export {
  createSafeError,
  isRetryable,
  PUBLIC_ERROR_CODES,
  INTERNAL_ERROR_CODES,
  publicCodeFor,
  redactVendorError,
  safeMessageFor,
  statusFor,
} from './errors.js';

export {
  conversationDigest,
  DEFAULT_MAX_TOKENS,
  estimateConversationTokens,
  estimateTokens,
  normalizePayload,
  ORACLE_REF,
  resolveMaxTokens,
  semanticProjection,
  utf8ByteLength,
} from './normalize.js';

export { bifrostEndpointFor, renderToDialect, toBifrostRequest } from './render.js';
