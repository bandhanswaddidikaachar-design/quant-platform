// ============================================================================
// QuantRouter — Multi-Account BYO Subscription Pool & Quota Router
//               (OmniRoute + Bifrost Pattern with Quant Credits Fallback)
// ============================================================================
//
// CAPABILITIES:
//   1. Multi-provider BYO pool: gemini, anthropic, openai, deepseek, groq,
//      ollama, quant-vllm.
//   2. Priority-ordered + round-robin selection with per-account sliding-window
//      RPM and UTC-day daily quota tracking.
//   3. Automatic cooldown & instant failover on HTTP 429 (rate-limit),
//      503/500 (upstream failure), 401/403 (auth error), or transport error.
//   4. Seamless fail-closed fallback to Quant Credits / Quant Free Tier via a
//      pluggable UsageGate callback when all BYO accounts are exhausted.
//   5. Model alias resolution (quant/auto-fast, quant/auto-pro,
//      gemini-3.8-flash, claude-opus, etc.).
//   6. Zero secret leakage in pool status or error payloads.

import { randomUUID } from 'node:crypto';
import { createRouterError, QuantRouterError } from './errors.js';
import {
  CredentialVault,
  type CredentialAuthType,
  type CredentialVaultOptions,
} from './vault.js';

export type AIProvider =
  | 'gemini'
  | 'anthropic'
  | 'openai'
  | 'deepseek'
  | 'groq'
  | 'ollama'
  | 'quant-vllm';

export const SUPPORTED_PROVIDERS: readonly AIProvider[] = Object.freeze([
  'gemini',
  'anthropic',
  'openai',
  'deepseek',
  'groq',
  'ollama',
  'quant-vllm',
]);

export const VALID_PROVIDERS: ReadonlySet<string> = new Set<string>(SUPPORTED_PROVIDERS);

export type BillingMode = 'byo' | 'quant-credits';

export interface ModelRouteCandidate {
  readonly provider: AIProvider;
  readonly upstreamModel: string;
}

export interface ModelCatalogEntry {
  readonly id: string;
  readonly ownedBy: string;
  readonly description: string;
  readonly candidates: readonly ModelRouteCandidate[];
  readonly quantFallbackModel: string;
  readonly estimatedCreditsPerRequest: number;
}

export const MODEL_CATALOG: readonly ModelCatalogEntry[] = Object.freeze([
  {
    id: 'quant/auto-fast',
    ownedBy: 'quant-router',
    description: 'Auto-routed low-latency model across BYO fast accounts with Quant vLLM fallback.',
    candidates: [
      { provider: 'gemini', upstreamModel: 'gemini-3.8-flash' },
      { provider: 'groq', upstreamModel: 'llama-3.3-70b-versatile' },
      { provider: 'openai', upstreamModel: 'gpt-4.1-mini' },
      { provider: 'deepseek', upstreamModel: 'deepseek-chat' },
      { provider: 'ollama', upstreamModel: 'llama3.2' },
    ],
    quantFallbackModel: 'quant-fast-v1',
    estimatedCreditsPerRequest: 5,
  },
  {
    id: 'quant/auto-pro',
    ownedBy: 'quant-router',
    description: 'Auto-routed frontier reasoning model across BYO pro accounts with Quant vLLM fallback.',
    candidates: [
      { provider: 'anthropic', upstreamModel: 'claude-opus-4-6' },
      { provider: 'gemini', upstreamModel: 'gemini-4-argon' },
      { provider: 'openai', upstreamModel: 'gpt-4.1' },
      { provider: 'deepseek', upstreamModel: 'deepseek-reasoner' },
    ],
    quantFallbackModel: 'quant-pro-v1',
    estimatedCreditsPerRequest: 25,
  },
  {
    id: 'gemini-3.8-flash',
    ownedBy: 'google',
    description: 'Gemini 3.8 Flash fast multimodal model.',
    candidates: [{ provider: 'gemini', upstreamModel: 'gemini-3.8-flash' }],
    quantFallbackModel: 'quant-fast-v1',
    estimatedCreditsPerRequest: 5,
  },
  {
    id: 'gemini-4-argon',
    ownedBy: 'google',
    description: 'Gemini 4 Argon flagship reasoning model.',
    candidates: [{ provider: 'gemini', upstreamModel: 'gemini-4-argon' }],
    quantFallbackModel: 'quant-pro-v1',
    estimatedCreditsPerRequest: 20,
  },
  {
    id: 'claude-opus',
    ownedBy: 'anthropic',
    description: 'Claude Opus frontier coding and reasoning model.',
    candidates: [{ provider: 'anthropic', upstreamModel: 'claude-opus-4-6' }],
    quantFallbackModel: 'quant-pro-v1',
    estimatedCreditsPerRequest: 30,
  },
  {
    id: 'claude-sonnet',
    ownedBy: 'anthropic',
    description: 'Claude Sonnet balanced coding model.',
    candidates: [{ provider: 'anthropic', upstreamModel: 'claude-sonnet-4-6' }],
    quantFallbackModel: 'quant-pro-v1',
    estimatedCreditsPerRequest: 15,
  },
  {
    id: 'gpt-4.1',
    ownedBy: 'openai',
    description: 'OpenAI GPT-4.1 flagship model.',
    candidates: [{ provider: 'openai', upstreamModel: 'gpt-4.1' }],
    quantFallbackModel: 'quant-pro-v1',
    estimatedCreditsPerRequest: 20,
  },
  {
    id: 'gpt-4.1-mini',
    ownedBy: 'openai',
    description: 'OpenAI GPT-4.1 Mini fast model.',
    candidates: [{ provider: 'openai', upstreamModel: 'gpt-4.1-mini' }],
    quantFallbackModel: 'quant-fast-v1',
    estimatedCreditsPerRequest: 5,
  },
  {
    id: 'deepseek-r1',
    ownedBy: 'deepseek',
    description: 'DeepSeek Reasoner model.',
    candidates: [{ provider: 'deepseek', upstreamModel: 'deepseek-reasoner' }],
    quantFallbackModel: 'quant-pro-v1',
    estimatedCreditsPerRequest: 10,
  },
  {
    id: 'deepseek-chat',
    ownedBy: 'deepseek',
    description: 'DeepSeek Chat fast general model.',
    candidates: [{ provider: 'deepseek', upstreamModel: 'deepseek-chat' }],
    quantFallbackModel: 'quant-fast-v1',
    estimatedCreditsPerRequest: 4,
  },
  {
    id: 'llama-3.3-70b',
    ownedBy: 'meta',
    description: 'Llama 3.3 70B routed across Groq and local Ollama.',
    candidates: [
      { provider: 'groq', upstreamModel: 'llama-3.3-70b-versatile' },
      { provider: 'ollama', upstreamModel: 'llama3.3:70b' },
    ],
    quantFallbackModel: 'quant-fast-v1',
    estimatedCreditsPerRequest: 4,
  },
  {
    id: 'quant-vllm-fast',
    ownedBy: 'quant-vllm',
    description: 'Sovereign Quant-hosted vLLM fast cluster.',
    candidates: [{ provider: 'quant-vllm', upstreamModel: 'quant-fast-v1' }],
    quantFallbackModel: 'quant-fast-v1',
    estimatedCreditsPerRequest: 5,
  },
]);

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
}

export interface ChatCompletionRequest {
  readonly ownerId: string;
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly requestId?: string;
  /** Allow fallback to Quant Credits / Quant Free Tier when BYO pool is exhausted. Defaults to true. */
  readonly allowQuantFallback?: boolean;
}

export interface ChatCompletionUsage {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly total_tokens: number;
}

export interface OpenAIChatCompletionResponse {
  readonly id: string;
  readonly object: 'chat.completion';
  readonly created: number;
  readonly model: string;
  readonly choices: readonly [
    {
      readonly index: 0;
      readonly message: {
        readonly role: 'assistant';
        readonly content: string;
      };
      readonly finish_reason: 'stop' | 'length' | 'content_filter';
    },
  ];
  readonly usage: ChatCompletionUsage;
}

export interface RoutingMetadata {
  readonly provider: AIProvider;
  readonly accountId: string;
  readonly billingMode: BillingMode;
  readonly requestedModel: string;
  readonly upstreamModel: string;
  readonly failoverAttempts: number;
  readonly reservationId?: string;
  readonly creditsCharged?: number;
}

export interface RoutedChatCompletionResult {
  readonly completion: OpenAIChatCompletionResponse;
  readonly routing: RoutingMetadata;
}

export interface RegisterAccountInput {
  readonly accountId?: string;
  readonly ownerId: string;
  readonly provider: AIProvider;
  readonly secret: string;
  readonly authType?: CredentialAuthType;
  readonly label?: string;
  /** Lower number = higher priority (default 10). Equal priority balances round-robin. */
  readonly priority?: number;
  /** Requests per sliding 60-second window (default 60). */
  readonly rpmLimit?: number;
  /** Requests per UTC calendar day (default 1000). */
  readonly dailyLimit?: number;
  readonly baseUrl?: string;
  readonly models?: readonly string[];
  readonly enabled?: boolean;
}

export type PoolAccountHealth = 'healthy' | 'cooldown' | 'quota_exhausted' | 'disabled';

export interface PoolAccountStatus {
  readonly accountId: string;
  readonly ownerId: string;
  readonly provider: AIProvider;
  readonly authType: CredentialAuthType;
  readonly label: string;
  readonly redactedPreview: string;
  readonly priority: number;
  readonly enabled: boolean;
  readonly health: PoolAccountHealth;
  readonly cooldownUntil: string | null;
  readonly cooldownRemainingMs: number;
  readonly rpmUsed: number;
  readonly rpmLimit: number;
  readonly dailyUsed: number;
  readonly dailyLimit: number;
  readonly totalRequests: number;
  readonly totalFailures: number;
  readonly consecutiveErrors: number;
  readonly lastError?: string;
  readonly lastUsedAt: string | null;
}

export interface PoolStatusSnapshot {
  readonly accounts: readonly PoolAccountStatus[];
  readonly summary: {
    readonly total: number;
    readonly healthy: number;
    readonly cooldown: number;
    readonly quotaExhausted: number;
    readonly disabled: number;
  };
}

export interface UpstreamCallInput {
  readonly provider: AIProvider;
  readonly accountId: string;
  readonly billingMode: BillingMode;
  readonly apiKey: string;
  readonly authType: CredentialAuthType;
  readonly baseUrl?: string;
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly temperature?: number;
  readonly maxTokens?: number;
}

export interface UpstreamCallResponse {
  readonly status: number;
  readonly content?: string;
  readonly usage?: ChatCompletionUsage;
  readonly finishReason?: 'stop' | 'length' | 'content_filter';
  readonly retryAfterMs?: number;
  readonly errorMessage?: string;
}

export interface UpstreamTransport {
  send(input: UpstreamCallInput): Promise<UpstreamCallResponse>;
}

export interface UsageGateFallbackReservation {
  readonly reservationId: string;
  readonly estimatedCredits: number;
}

export interface UsageGateFallbackPort {
  reserve(input: {
    ownerId: string;
    actionKey: string;
    model: string;
    estimatedCredits: number;
  }): Promise<UsageGateFallbackReservation> | UsageGateFallbackReservation;
  settle(input: {
    reservationId: string;
    ownerId: string;
    actionKey: string;
    actualCredits: number;
  }): Promise<void> | void;
  release(input: {
    reservationId: string;
    ownerId: string;
    actionKey: string;
    reason: string;
  }): Promise<void> | void;
}

export interface QuantRouterEngineOptions {
  readonly vault?: CredentialVault;
  readonly vaultOptions?: CredentialVaultOptions;
  readonly transport?: UpstreamTransport;
  readonly usageGate?: UsageGateFallbackPort;
  readonly quantVllmBaseUrl?: string;
  readonly quantVllmApiKey?: string;
  /** Cooldown base duration on HTTP 429 (default 30_000 ms). */
  readonly rateLimitCooldownMs?: number;
  /** Cooldown base duration on HTTP 500/503 (default 15_000 ms). */
  readonly serverErrorCooldownMs?: number;
  /** Maximum exponential backoff cooldown cap (default 300_000 ms). */
  readonly maxCooldownMs?: number;
  readonly now?: () => Date;
  readonly generateId?: () => string;
}

interface InternalPoolAccount {
  readonly accountId: string;
  readonly ownerId: string;
  readonly provider: AIProvider;
  readonly authType: CredentialAuthType;
  readonly label: string;
  readonly priority: number;
  readonly rpmLimit: number;
  readonly dailyLimit: number;
  readonly baseUrl?: string;
  readonly models?: ReadonlySet<string>;
  enabled: boolean;
  requestTimestampsMs: number[];
  dailyUtcDay: string;
  dailyCount: number;
  cooldownUntilMs: number | null;
  consecutiveErrors: number;
  totalRequests: number;
  totalFailures: number;
  lastError?: string;
  lastUsedAtMs: number | null;
  lastSelectedSeq: number;
}

export interface ResolvedModelRoute {
  readonly requestedModel: string;
  readonly candidates: readonly ModelRouteCandidate[];
  readonly quantFallbackModel: string;
  readonly estimatedCredits: number;
}

const DEFAULT_PROVIDER_URLS: Readonly<Record<AIProvider, string>> = Object.freeze({
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  deepseek: 'https://api.deepseek.com/v1',
  groq: 'https://api.groq.com/openai/v1',
  ollama: 'http://127.0.0.1:11434/v1',
  'quant-vllm': 'http://127.0.0.1:8000/v1',
});

function parseRetryAfterHeader(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(value);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    return diff > 0 ? diff : undefined;
  }
  return undefined;
}

/**
 * Real production HTTP transport using Node 24 built-in fetch.
 * Handles OpenAI-compatible, Anthropic Messages, and Gemini generateContent APIs.
 */
export class FetchUpstreamTransport implements UpstreamTransport {
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = globalThis.fetch) {
    this.fetchImpl = fetchImpl;
  }

  async send(input: UpstreamCallInput): Promise<UpstreamCallResponse> {
    const baseUrl = (input.baseUrl ?? DEFAULT_PROVIDER_URLS[input.provider]).replace(/\/+$/, '');

    try {
      if (input.provider === 'anthropic') {
        const systemMessages = input.messages
          .filter((m) => m.role === 'system')
          .map((m) => m.content)
          .join('\n');
        const userAssistant = input.messages
          .filter((m) => m.role !== 'system')
          .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));

        const res = await this.fetchImpl(`${baseUrl}/messages`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': input.apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: input.model,
            max_tokens: input.maxTokens ?? 1024,
            ...(systemMessages ? { system: systemMessages } : {}),
            ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
            messages: userAssistant,
          }),
        });

        const retryAfterMs = parseRetryAfterHeader(res.headers.get('retry-after'));
        if (!res.ok) {
          return {
            status: res.status,
            retryAfterMs,
            errorMessage: await res.text(),
          };
        }

        const data = (await res.json()) as {
          content?: Array<{ text?: string }>;
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        const content = data.content?.map((c) => c.text ?? '').join('') ?? '';
        const promptTokens = data.usage?.input_tokens ?? 0;
        const completionTokens = data.usage?.output_tokens ?? 0;
        return {
          status: 200,
          content,
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            total_tokens: promptTokens + completionTokens,
          },
          finishReason: 'stop',
        };
      }

      if (input.provider === 'gemini') {
        const contents = input.messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        }));

        const url = `${baseUrl}/models/${encodeURIComponent(input.model)}:generateContent`;
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (input.authType === 'oauth_token') {
          headers.authorization = `Bearer ${input.apiKey}`;
        } else {
          headers['x-goog-api-key'] = input.apiKey;
        }

        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ contents }),
        });

        const retryAfterMs = parseRetryAfterHeader(res.headers.get('retry-after'));
        if (!res.ok) {
          return {
            status: res.status,
            retryAfterMs,
            errorMessage: await res.text(),
          };
        }

        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            totalTokenCount?: number;
          };
        };
        const content =
          data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
        const promptTokens = data.usageMetadata?.promptTokenCount ?? 0;
        const completionTokens = data.usageMetadata?.candidatesTokenCount ?? 0;
        return {
          status: 200,
          content,
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            total_tokens: data.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens,
          },
          finishReason: 'stop',
        };
      }

      // OpenAI-compatible wire format: openai, deepseek, groq, ollama, quant-vllm.
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (input.apiKey.length > 0) {
        headers.authorization = `Bearer ${input.apiKey}`;
      }

      const res = await this.fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: input.model,
          messages: input.messages,
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
          ...(input.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}),
        }),
      });

      const retryAfterMs = parseRetryAfterHeader(res.headers.get('retry-after'));
      if (!res.ok) {
        return {
          status: res.status,
          retryAfterMs,
          errorMessage: await res.text(),
        };
      }

      const data = (await res.json()) as {
        choices?: Array<{
          message?: { content?: string };
          finish_reason?: 'stop' | 'length' | 'content_filter';
        }>;
        usage?: ChatCompletionUsage;
      };
      const content = data.choices?.[0]?.message?.content ?? '';
      const usage = data.usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
      return {
        status: 200,
        content,
        usage,
        finishReason: data.choices?.[0]?.finish_reason ?? 'stop',
      };
    } catch (err) {
      return {
        status: 503,
        errorMessage: err instanceof Error ? err.message : 'Upstream network error',
      };
    }
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function utcDayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const ONE_MINUTE_MS = 60_000;

export class QuantRouterEngine {
  readonly vault: CredentialVault;
  private readonly ownsVault: boolean;
  private readonly transport: UpstreamTransport;
  private readonly usageGate?: UsageGateFallbackPort;
  private readonly quantVllmBaseUrl: string;
  private readonly quantVllmApiKey: string;
  private readonly rateLimitCooldownMs: number;
  private readonly serverErrorCooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly now: () => Date;
  private readonly generateId: () => string;

  private readonly accounts = new Map<string, InternalPoolAccount>();
  private readonly catalogById = new Map<string, ModelCatalogEntry>();
  private selectionCounter = 0;

  constructor(options: QuantRouterEngineOptions = {}) {
    this.ownsVault = options.vault === undefined;
    this.vault =
      options.vault ?? new CredentialVault({ ...options.vaultOptions, now: options.now });
    this.transport = options.transport ?? new FetchUpstreamTransport();
    this.usageGate = options.usageGate;
    this.quantVllmBaseUrl =
      options.quantVllmBaseUrl ??
      process.env.QUANT_VLLM_BASE_URL ??
      DEFAULT_PROVIDER_URLS['quant-vllm'];
    this.quantVllmApiKey = options.quantVllmApiKey ?? process.env.QUANT_VLLM_API_KEY ?? '';
    this.rateLimitCooldownMs = options.rateLimitCooldownMs ?? 30_000;
    this.serverErrorCooldownMs = options.serverErrorCooldownMs ?? 15_000;
    this.maxCooldownMs = options.maxCooldownMs ?? 300_000;
    this.now = options.now ?? (() => new Date());
    this.generateId = options.generateId ?? (() => randomUUID());

    for (const entry of MODEL_CATALOG) {
      this.catalogById.set(entry.id, entry);
    }
  }

  listModels(): readonly ModelCatalogEntry[] {
    return MODEL_CATALOG;
  }

  close(): void {
    if (this.ownsVault) {
      this.vault.close();
    }
  }

  /**
   * Resolve a requested model or Quant alias into ordered provider/model
   * candidates plus the sovereign Quant vLLM fallback model.
   */
  resolveModel(requestedModel: string): ResolvedModelRoute {
    if (!isNonEmptyString(requestedModel)) {
      throw createRouterError('model is required', 400, 'INVALID_REQUEST');
    }

    const trimmed = requestedModel.trim();
    const known = this.catalogById.get(trimmed);
    if (known) {
      return Object.freeze({
        requestedModel: trimmed,
        candidates: known.candidates,
        quantFallbackModel: known.quantFallbackModel,
        estimatedCredits: known.estimatedCreditsPerRequest,
      });
    }

    // Explicit `provider/model` syntax (e.g. `anthropic/claude-opus-4-6`, `ollama/qwen2.5-coder`).
    const slashIdx = trimmed.indexOf('/');
    if (slashIdx > 0) {
      const maybeProvider = trimmed.slice(0, slashIdx);
      const upstreamModel = trimmed.slice(slashIdx + 1);
      if (VALID_PROVIDERS.has(maybeProvider) && upstreamModel.length > 0) {
        return Object.freeze({
          requestedModel: trimmed,
          candidates: Object.freeze([{ provider: maybeProvider as AIProvider, upstreamModel }]),
          quantFallbackModel: 'quant-fast-v1',
          estimatedCredits: 10,
        });
      }
    }

    // Prefix inference for well-known model families.
    if (trimmed.startsWith('gemini-')) {
      const candidates: readonly ModelRouteCandidate[] = Object.freeze([
        { provider: 'gemini', upstreamModel: trimmed },
      ]);
      return Object.freeze({
        requestedModel: trimmed,
        candidates,
        quantFallbackModel: 'quant-fast-v1',
        estimatedCredits: 10,
      });
    }
    if (trimmed.startsWith('claude-')) {
      const candidates: readonly ModelRouteCandidate[] = Object.freeze([
        { provider: 'anthropic', upstreamModel: trimmed },
      ]);
      return Object.freeze({
        requestedModel: trimmed,
        candidates,
        quantFallbackModel: 'quant-pro-v1',
        estimatedCredits: 20,
      });
    }
    if (trimmed.startsWith('gpt-') || trimmed.startsWith('o3') || trimmed.startsWith('o4')) {
      const candidates: readonly ModelRouteCandidate[] = Object.freeze([
        { provider: 'openai', upstreamModel: trimmed },
      ]);
      return Object.freeze({
        requestedModel: trimmed,
        candidates,
        quantFallbackModel: 'quant-pro-v1',
        estimatedCredits: 15,
      });
    }
    if (trimmed.startsWith('deepseek-')) {
      const candidates: readonly ModelRouteCandidate[] = Object.freeze([
        { provider: 'deepseek', upstreamModel: trimmed },
      ]);
      return Object.freeze({
        requestedModel: trimmed,
        candidates,
        quantFallbackModel: 'quant-fast-v1',
        estimatedCredits: 8,
      });
    }

    throw createRouterError(
      `Unknown model or alias '${trimmed}'`,
      400,
      'UNKNOWN_MODEL',
      { requestedModel: trimmed },
    );
  }

  /**
   * Register a BYO subscription account in the pool.
   * Secret is immediately encrypted at rest inside CredentialVault (AES-256-GCM)
   * and NEVER stored in plaintext on the account record or returned in responses.
   */
  registerAccount(input: RegisterAccountInput): PoolAccountStatus {
    if (!isNonEmptyString(input?.ownerId)) {
      throw createRouterError('ownerId is required', 400, 'INVALID_REQUEST');
    }
    if (!VALID_PROVIDERS.has(input.provider)) {
      throw createRouterError(
        `Unsupported provider '${String(input.provider)}'`,
        400,
        'INVALID_PROVIDER',
      );
    }
    if (!isNonEmptyString(input.secret)) {
      throw createRouterError('secret is required', 400, 'INVALID_REQUEST');
    }

    const priority = input.priority ?? 10;
    const rpmLimit = input.rpmLimit ?? 60;
    const dailyLimit = input.dailyLimit ?? 1000;

    if (!Number.isInteger(priority) || priority < 0) {
      throw createRouterError('priority must be a non-negative integer', 400, 'INVALID_REQUEST');
    }
    if (!Number.isInteger(rpmLimit) || rpmLimit <= 0) {
      throw createRouterError('rpmLimit must be a positive integer', 400, 'INVALID_REQUEST');
    }
    if (!Number.isInteger(dailyLimit) || dailyLimit <= 0) {
      throw createRouterError('dailyLimit must be a positive integer', 400, 'INVALID_REQUEST');
    }

    const accountId = isNonEmptyString(input.accountId)
      ? input.accountId.trim()
      : `acct_${input.provider}_${this.generateId().slice(0, 8)}`;

    const meta = this.vault.store({
      accountId,
      ownerId: input.ownerId,
      provider: input.provider,
      secret: input.secret,
      authType: input.authType ?? 'api_key',
      label: input.label,
    });

    const nowMs = this.now().getTime();
    const record: InternalPoolAccount = {
      accountId,
      ownerId: input.ownerId,
      provider: input.provider,
      authType: meta.authType,
      label: meta.label,
      priority,
      rpmLimit,
      dailyLimit,
      baseUrl: input.baseUrl,
      models: input.models && input.models.length > 0 ? new Set(input.models) : undefined,
      enabled: input.enabled ?? true,
      requestTimestampsMs: [],
      dailyUtcDay: utcDayOf(nowMs),
      dailyCount: 0,
      cooldownUntilMs: null,
      consecutiveErrors: 0,
      totalRequests: 0,
      totalFailures: 0,
      lastUsedAtMs: null,
      lastSelectedSeq: 0,
    };

    this.accounts.set(accountId, record);
    return this.toAccountStatus(record, nowMs);
  }

  removeAccount(accountId: string): boolean {
    this.vault.delete(accountId);
    return this.accounts.delete(accountId);
  }

  /**
   * Return redacted status of all pool accounts (or filtered by ownerId).
   * Guaranteed ZERO plaintext secrets or ciphertext anywhere in the snapshot.
   */
  getPoolStatus(ownerId?: string): PoolStatusSnapshot {
    const nowMs = this.now().getTime();
    const list: PoolAccountStatus[] = [];
    let healthy = 0;
    let cooldown = 0;
    let quotaExhausted = 0;
    let disabled = 0;

    for (const account of this.accounts.values()) {
      if (ownerId !== undefined && account.ownerId !== ownerId) continue;
      const status = this.toAccountStatus(account, nowMs);
      list.push(status);
      switch (status.health) {
        case 'healthy':
          healthy++;
          break;
        case 'cooldown':
          cooldown++;
          break;
        case 'quota_exhausted':
          quotaExhausted++;
          break;
        case 'disabled':
          disabled++;
          break;
      }
    }

    list.sort((a, b) => a.priority - b.priority || a.accountId.localeCompare(b.accountId));

    return Object.freeze({
      accounts: Object.freeze(list),
      summary: Object.freeze({
        total: list.length,
        healthy,
        cooldown,
        quotaExhausted,
        disabled,
      }),
    });
  }

  /**
   * Execute an OpenAI-compatible chat completion across the user's BYO
   * subscription pool with priority/round-robin selection, instant 429/503/500
   * cooldown failover, and seamless fallback to Quant Credits when exhausted.
   */
  async chatCompletion(request: ChatCompletionRequest): Promise<RoutedChatCompletionResult> {
    if (!isNonEmptyString(request?.ownerId)) {
      throw createRouterError('ownerId is required', 400, 'INVALID_REQUEST');
    }
    if (!Array.isArray(request.messages) || request.messages.length === 0) {
      throw createRouterError('messages must be a non-empty array', 400, 'INVALID_REQUEST');
    }

    const resolved = this.resolveModel(request.model);
    const triedAccountIds = new Set<string>();
    let failoverAttempts = 0;

    // 1. Attempt all eligible BYO accounts in priority + round-robin order.
    while (true) {
      const nowMs = this.now().getTime();
      const next = this.selectNextEligibleAccount(
        request.ownerId,
        resolved.candidates,
        triedAccountIds,
        nowMs,
      );
      if (!next) break;

      const { account, upstreamModel } = next;
      triedAccountIds.add(account.accountId);
      account.lastSelectedSeq = ++this.selectionCounter;

      const apiKey = this.vault.decrypt(account.accountId, account.ownerId, account.provider);
      const upstreamRes = await this.transport.send({
        provider: account.provider,
        accountId: account.accountId,
        billingMode: 'byo',
        apiKey,
        authType: account.authType,
        baseUrl: account.baseUrl,
        model: upstreamModel,
        messages: request.messages,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
      });

      const completedMs = this.now().getTime();
      this.recordAccountAttempt(account, completedMs);

      if (upstreamRes.status >= 200 && upstreamRes.status < 300) {
        account.consecutiveErrors = 0;
        account.cooldownUntilMs = null;
        account.lastError = undefined;

        const completion = this.buildCompletion(
          upstreamModel,
          upstreamRes,
          completedMs,
        );
        return Object.freeze({
          completion,
          routing: Object.freeze({
            provider: account.provider,
            accountId: account.accountId,
            billingMode: 'byo',
            requestedModel: resolved.requestedModel,
            upstreamModel,
            failoverAttempts,
          }),
        });
      }

      // 429 (rate limit), 500/502/503/504 (server fault), 401/403 (key auth fault) -> cooldown & failover!
      if (
        upstreamRes.status === 429 ||
        upstreamRes.status === 401 ||
        upstreamRes.status === 403 ||
        upstreamRes.status >= 500
      ) {
        this.applyAccountCooldown(account, upstreamRes, completedMs);
        failoverAttempts++;
        continue;
      }

      // Client error (e.g. 400 invalid prompt) — do not poison account cooldown; return error directly.
      throw createRouterError(
        upstreamRes.errorMessage ?? `Upstream provider rejected request (HTTP ${upstreamRes.status})`,
        upstreamRes.status >= 400 && upstreamRes.status < 500 ? upstreamRes.status : 502,
        'UPSTREAM_ERROR',
        { provider: account.provider, accountId: account.accountId, upstreamStatus: upstreamRes.status },
      );
    }

    // 2. All BYO accounts exhausted/in-cooldown/missing -> Seamless fallback to Quant Credits!
    const allowFallback = request.allowQuantFallback ?? true;
    if (allowFallback && this.usageGate) {
      return this.executeQuantCreditsFallback(request, resolved, failoverAttempts);
    }

    throw createRouterError(
      `No eligible BYO accounts available for model '${resolved.requestedModel}'` +
        (allowFallback ? ' and no Quant Credits fallback gate is configured' : ' (Quant fallback disabled)'),
      503,
      'NO_AVAILABLE_ACCOUNT',
      {
        requestedModel: resolved.requestedModel,
        triedAccounts: [...triedAccountIds],
        failoverAttempts,
      },
    );
  }

  private async executeQuantCreditsFallback(
    request: ChatCompletionRequest,
    resolved: ResolvedModelRoute,
    failoverAttempts: number,
  ): Promise<RoutedChatCompletionResult> {
    const usageGate = this.usageGate!;
    const actionKey = request.requestId ?? `router:${this.generateId()}`;

    // Fail closed: reserve credits BEFORE executing Quant-managed compute.
    let reservation: UsageGateFallbackReservation;
    try {
      reservation = await usageGate.reserve({
        ownerId: request.ownerId,
        actionKey,
        model: resolved.quantFallbackModel,
        estimatedCredits: resolved.estimatedCredits,
      });
    } catch (err) {
      if (err instanceof QuantRouterError) throw err;
      const code = (err as { code?: string })?.code;
      const status = (err as { statusCode?: number })?.statusCode ?? 402;
      throw createRouterError(
        err instanceof Error ? err.message : 'Insufficient Quant credits for fallback',
        status,
        code === 'OUT_OF_CREDITS' || status === 402 ? 'OUT_OF_CREDITS' : 'UPSTREAM_ERROR',
      );
    }

    try {
      const upstreamRes = await this.transport.send({
        provider: 'quant-vllm',
        accountId: 'quant-credits-pool',
        billingMode: 'quant-credits',
        apiKey: this.quantVllmApiKey,
        authType: 'api_key',
        baseUrl: this.quantVllmBaseUrl,
        model: resolved.quantFallbackModel,
        messages: request.messages,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
      });

      if (upstreamRes.status < 200 || upstreamRes.status >= 300) {
        await usageGate.release({
          reservationId: reservation.reservationId,
          ownerId: request.ownerId,
          actionKey,
          reason: `quant_vllm_http_${upstreamRes.status}`,
        });
        throw createRouterError(
          upstreamRes.errorMessage ?? `Quant Credits fallback upstream error (HTTP ${upstreamRes.status})`,
          502,
          'UPSTREAM_ERROR',
          { provider: 'quant-vllm', upstreamStatus: upstreamRes.status },
        );
      }

      const totalTokens = upstreamRes.usage?.total_tokens ?? 0;
      const actualCredits =
        totalTokens > 0
          ? Math.max(1, Math.min(reservation.estimatedCredits, Math.ceil(totalTokens / 200)))
          : reservation.estimatedCredits;

      await usageGate.settle({
        reservationId: reservation.reservationId,
        ownerId: request.ownerId,
        actionKey,
        actualCredits,
      });

      const completion = this.buildCompletion(
        resolved.quantFallbackModel,
        upstreamRes,
        this.now().getTime(),
      );

      return Object.freeze({
        completion,
        routing: Object.freeze({
          provider: 'quant-vllm',
          accountId: 'quant-credits-pool',
          billingMode: 'quant-credits',
          requestedModel: resolved.requestedModel,
          upstreamModel: resolved.quantFallbackModel,
          failoverAttempts,
          reservationId: reservation.reservationId,
          creditsCharged: actualCredits,
        }),
      });
    } catch (err) {
      if (!(err instanceof QuantRouterError)) {
        await usageGate.release({
          reservationId: reservation.reservationId,
          ownerId: request.ownerId,
          actionKey,
          reason: 'quant_vllm_exception',
        });
      }
      throw err;
    }
  }

  private selectNextEligibleAccount(
    ownerId: string,
    candidates: readonly ModelRouteCandidate[],
    triedAccountIds: ReadonlySet<string>,
    nowMs: number,
  ): { account: InternalPoolAccount; upstreamModel: string } | undefined {
    const eligible: Array<{
      account: InternalPoolAccount;
      upstreamModel: string;
      candidateIndex: number;
    }> = [];

    for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
      const candidate = candidates[candidateIndex]!;
      for (const account of this.accounts.values()) {
        if (triedAccountIds.has(account.accountId)) continue;
        if (!account.enabled) continue;
        if (account.provider !== candidate.provider) continue;
        if (account.ownerId !== ownerId && account.ownerId !== '*' && account.ownerId !== 'shared') {
          continue;
        }
        if (account.models && !account.models.has(candidate.upstreamModel)) continue;

        this.pruneCounters(account, nowMs);

        if (account.cooldownUntilMs !== null && nowMs < account.cooldownUntilMs) continue;
        if (account.requestTimestampsMs.length >= account.rpmLimit) continue;
        if (account.dailyCount >= account.dailyLimit) continue;

        eligible.push({ account, upstreamModel: candidate.upstreamModel, candidateIndex });
      }
    }

    if (eligible.length === 0) return undefined;

    // Priority ascending -> alias candidate preference -> least-recently-selected (round-robin).
    eligible.sort(
      (a, b) =>
        a.account.priority - b.account.priority ||
        a.candidateIndex - b.candidateIndex ||
        a.account.lastSelectedSeq - b.account.lastSelectedSeq,
    );

    const winner = eligible[0]!;
    return { account: winner.account, upstreamModel: winner.upstreamModel };
  }

  private pruneCounters(account: InternalPoolAccount, nowMs: number): void {
    const cutoff = nowMs - ONE_MINUTE_MS;
    if (account.requestTimestampsMs.length > 0) {
      account.requestTimestampsMs = account.requestTimestampsMs.filter((ts) => ts > cutoff);
    }
    const today = utcDayOf(nowMs);
    if (account.dailyUtcDay !== today) {
      account.dailyUtcDay = today;
      account.dailyCount = 0;
    }
    if (account.cooldownUntilMs !== null && nowMs >= account.cooldownUntilMs) {
      account.cooldownUntilMs = null;
    }
  }

  private recordAccountAttempt(account: InternalPoolAccount, nowMs: number): void {
    this.pruneCounters(account, nowMs);
    account.requestTimestampsMs.push(nowMs);
    account.dailyCount++;
    account.totalRequests++;
    account.lastUsedAtMs = nowMs;
  }

  private applyAccountCooldown(
    account: InternalPoolAccount,
    res: UpstreamCallResponse,
    nowMs: number,
  ): void {
    account.totalFailures++;
    account.consecutiveErrors++;
    account.lastError = res.errorMessage ?? `HTTP ${res.status}`;

    const baseMs =
      res.status === 429
        ? this.rateLimitCooldownMs
        : res.status === 401 || res.status === 403
          ? this.maxCooldownMs
          : this.serverErrorCooldownMs;

    const backoffMs =
      res.retryAfterMs !== undefined && res.retryAfterMs > 0
        ? Math.min(this.maxCooldownMs, res.retryAfterMs)
        : Math.min(this.maxCooldownMs, baseMs * Math.pow(2, Math.max(0, account.consecutiveErrors - 1)));

    account.cooldownUntilMs = nowMs + backoffMs;
  }

  private toAccountStatus(account: InternalPoolAccount, nowMs: number): PoolAccountStatus {
    this.pruneCounters(account, nowMs);
    const meta = this.vault.getMetadata(account.accountId);
    const cooldownRemainingMs =
      account.cooldownUntilMs !== null ? Math.max(0, account.cooldownUntilMs - nowMs) : 0;

    let health: PoolAccountHealth = 'healthy';
    if (!account.enabled) {
      health = 'disabled';
    } else if (cooldownRemainingMs > 0) {
      health = 'cooldown';
    } else if (
      account.requestTimestampsMs.length >= account.rpmLimit ||
      account.dailyCount >= account.dailyLimit
    ) {
      health = 'quota_exhausted';
    }

    return Object.freeze({
      accountId: account.accountId,
      ownerId: account.ownerId,
      provider: account.provider,
      authType: account.authType,
      label: account.label,
      redactedPreview: meta?.redactedPreview ?? '***',
      priority: account.priority,
      enabled: account.enabled,
      health,
      cooldownUntil:
        account.cooldownUntilMs !== null ? new Date(account.cooldownUntilMs).toISOString() : null,
      cooldownRemainingMs,
      rpmUsed: account.requestTimestampsMs.length,
      rpmLimit: account.rpmLimit,
      dailyUsed: account.dailyCount,
      dailyLimit: account.dailyLimit,
      totalRequests: account.totalRequests,
      totalFailures: account.totalFailures,
      consecutiveErrors: account.consecutiveErrors,
      lastError: account.lastError,
      lastUsedAt: account.lastUsedAtMs !== null ? new Date(account.lastUsedAtMs).toISOString() : null,
    });
  }

  private buildCompletion(
    model: string,
    upstream: UpstreamCallResponse,
    nowMs: number,
  ): OpenAIChatCompletionResponse {
    const usage = upstream.usage ?? {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    };
    return Object.freeze({
      id: `chatcmpl-${this.generateId()}`,
      object: 'chat.completion',
      created: Math.floor(nowMs / 1000),
      model,
      choices: Object.freeze([
        Object.freeze({
          index: 0 as const,
          message: Object.freeze({
            role: 'assistant' as const,
            content: upstream.content ?? '',
          }),
          finish_reason: upstream.finishReason ?? ('stop' as const),
        }),
      ]) as OpenAIChatCompletionResponse['choices'],
      usage: Object.freeze({ ...usage }),
    });
  }
}
