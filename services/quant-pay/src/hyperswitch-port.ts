// ============================================================================
// QuantPay — Juspay Hyperswitch (Apache-2.0) Payment Orchestrator Port
//           + OpenMeter (Apache-2.0) CloudEvents Usage Metering Batcher
// ============================================================================
//
// SECURITY & FAIL-CLOSED GUARANTEES:
//   1. HyperswitchAdapter fails closed cleanly (503 PROVIDER_NOT_CONFIGURED)
//      when HYPERSWITCH_API_KEY is unconfigured — NEVER fabricates fake
//      checkout URLs or silently bypasses payment orchestration.
//   2. verifyWebhookSignature uses HMAC-SHA256 + crypto.timingSafeEqual and
//      rejects missing secrets, empty signatures, or tampered payloads.
//   3. OpenMeterEmitter batches CloudEvents 1.0 usage metering events cleanly
//      and flushes to OpenMeter HTTP ingest when configured.

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createPayError } from './errors.js';

export interface CheckoutSessionRequest {
  readonly ownerId: string;
  /** Amount in minor currency units (e.g. cents / paise, positive integer). */
  readonly amountMinor: number;
  /** ISO-4217 currency code (e.g. 'USD', 'INR', 'EUR'). */
  readonly currency: string;
  /** Whole credits to grant once the payment succeeds. */
  readonly credits: number;
  readonly idempotencyKey?: string;
  readonly returnUrl?: string;
  readonly description?: string;
  readonly metadata?: Record<string, unknown>;
}

export interface CheckoutSessionResult {
  readonly sessionId: string;
  readonly provider: 'hyperswitch';
  readonly checkoutUrl: string;
  readonly clientSecret?: string;
  readonly status: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly credits: number;
}

export interface PaymentOrchestratorPort {
  readonly name: string;
  isConfigured(): boolean;
  createCheckoutSession(input: CheckoutSessionRequest): Promise<CheckoutSessionResult>;
  verifyWebhookSignature(rawPayload: string, signature: string, secretOverride?: string): boolean;
}

export interface HyperswitchAdapterOptions {
  /** Defaults to process.env.HYPERSWITCH_API_KEY (must be non-empty to be configured). */
  readonly apiKey?: string;
  /** Defaults to process.env.HYPERSWITCH_BASE_URL ?? 'https://sandbox.hyperswitch.io'. */
  readonly baseUrl?: string;
  /** Defaults to process.env.HYPERSWITCH_WEBHOOK_SECRET. */
  readonly webhookSecret?: string;
  /** Optional Hyperswitch profile_id for multi-connector routing. */
  readonly profileId?: string;
  /** Injectable fetch implementation (defaults to global Node 24 fetch). */
  readonly fetchImpl?: typeof fetch;
}

interface HyperswitchPaymentResponse {
  payment_id?: string;
  client_secret?: string;
  status?: string;
  next_action?: {
    redirect_to_url?: string;
  };
  payment_link?: {
    link?: string;
  };
  error?: {
    message?: string;
    code?: string;
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export class HyperswitchAdapter implements PaymentOrchestratorPort {
  readonly name = 'hyperswitch';
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly webhookSecret: string;
  private readonly profileId?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HyperswitchAdapterOptions = {}) {
    this.apiKey = (options.apiKey ?? process.env.HYPERSWITCH_API_KEY ?? '').trim();
    this.baseUrl = (
      options.baseUrl ??
      process.env.HYPERSWITCH_BASE_URL ??
      'https://sandbox.hyperswitch.io'
    ).replace(/\/+$/, '');
    this.webhookSecret = (
      options.webhookSecret ??
      process.env.HYPERSWITCH_WEBHOOK_SECRET ??
      ''
    ).trim();
    this.profileId = options.profileId ?? process.env.HYPERSWITCH_PROFILE_ID;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  /**
   * Create a hosted checkout / payment intent session via Juspay Hyperswitch.
   * FAILS CLOSED with 503 PROVIDER_NOT_CONFIGURED when HYPERSWITCH_API_KEY is unset.
   */
  async createCheckoutSession(input: CheckoutSessionRequest): Promise<CheckoutSessionResult> {
    if (!this.isConfigured()) {
      throw createPayError(
        'Hyperswitch payment orchestrator is not configured: set HYPERSWITCH_API_KEY',
        503,
        'PROVIDER_NOT_CONFIGURED',
      );
    }

    if (!isNonEmptyString(input?.ownerId)) {
      throw createPayError('ownerId is required', 400, 'INVALID_REQUEST');
    }
    if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
      throw createPayError('amountMinor must be a positive integer', 400, 'INVALID_AMOUNT');
    }
    if (!Number.isInteger(input.credits) || input.credits <= 0) {
      throw createPayError('credits must be a positive integer', 400, 'INVALID_AMOUNT');
    }
    if (!isNonEmptyString(input.currency) || input.currency.trim().length !== 3) {
      throw createPayError(
        'currency must be a 3-letter ISO-4217 code (e.g. USD, INR)',
        400,
        'INVALID_REQUEST',
      );
    }

    const currency = input.currency.trim().toUpperCase();
    const idempotencyKey = input.idempotencyKey ?? `hs_${randomUUID()}`;

    const bodyPayload: Record<string, unknown> = {
      amount: input.amountMinor,
      currency,
      customer_id: input.ownerId,
      confirm: false,
      capture_method: 'automatic',
      payment_link: true,
      description: input.description ?? `QuantPay credit top-up (${input.credits} credits)`,
      return_url: input.returnUrl,
      metadata: {
        owner_id: input.ownerId,
        credits: String(input.credits),
        source: 'quant-pay',
        ...(input.metadata ?? {}),
      },
    };
    if (this.profileId) {
      bodyPayload.profile_id = this.profileId;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/payments`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'api-key': this.apiKey,
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify(bodyPayload),
      });
    } catch (err) {
      throw createPayError(
        `Hyperswitch transport error: ${err instanceof Error ? err.message : String(err)}`,
        502,
        'PROVIDER_ERROR',
      );
    }

    const rawText = await response.text();
    let parsed: HyperswitchPaymentResponse = {};
    try {
      parsed = rawText ? (JSON.parse(rawText) as HyperswitchPaymentResponse) : {};
    } catch {
      throw createPayError(
        `Hyperswitch returned non-JSON response (HTTP ${response.status})`,
        502,
        'PROVIDER_ERROR',
      );
    }

    if (!response.ok) {
      throw createPayError(
        parsed.error?.message ?? `Hyperswitch API error (HTTP ${response.status})`,
        response.status >= 400 && response.status < 500 ? 400 : 502,
        'PROVIDER_ERROR',
        { upstreamStatus: response.status, upstreamCode: parsed.error?.code },
      );
    }

    if (!isNonEmptyString(parsed.payment_id)) {
      throw createPayError(
        'Hyperswitch response missing payment_id',
        502,
        'PROVIDER_ERROR',
      );
    }

    const checkoutUrl =
      parsed.payment_link?.link ??
      parsed.next_action?.redirect_to_url ??
      `${this.baseUrl}/payment_link/${parsed.payment_id}`;

    return Object.freeze({
      sessionId: parsed.payment_id,
      provider: 'hyperswitch',
      checkoutUrl,
      clientSecret: parsed.client_secret,
      status: parsed.status ?? 'requires_payment_method',
      amountMinor: input.amountMinor,
      currency,
      credits: input.credits,
    });
  }

  /**
   * Compute canonical lowercase hex HMAC-SHA256 webhook signature.
   */
  static computeWebhookSignature(rawPayload: string, secret: string): string {
    return createHmac('sha256', secret).update(rawPayload, 'utf8').digest('hex');
  }

  /**
   * Constant-time HMAC-SHA256 webhook signature verification.
   * Fails closed (returns false) if secret is missing, signature is empty,
   * or digest differs in length or bytes.
   */
  verifyWebhookSignature(
    rawPayload: string,
    signature: string,
    secretOverride?: string,
  ): boolean {
    const secret = (secretOverride ?? this.webhookSecret).trim();
    if (
      typeof rawPayload !== 'string' ||
      typeof signature !== 'string' ||
      secret.length === 0 ||
      signature.trim().length === 0
    ) {
      return false;
    }

    const normalizedSig = signature
      .trim()
      .replace(/^(sha256=|v1=)/i, '')
      .toLowerCase();
    const expected = HyperswitchAdapter.computeWebhookSignature(rawPayload, secret);

    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(normalizedSig, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }
}

// ---------------------------------------------------------------------------
// OpenMeterEmitter (Apache-2.0 CloudEvents 1.0 Usage Metering Batcher)
// ---------------------------------------------------------------------------

export interface OpenMeterCloudEvent {
  readonly specversion: '1.0';
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly subject: string;
  readonly time: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface OpenMeterEmitInput {
  readonly id?: string;
  readonly type: string;
  readonly subject: string;
  readonly time?: string;
  readonly data: Record<string, unknown>;
}

export interface OpenMeterFlushResult {
  readonly flushedCount: number;
  readonly deliveredRemote: boolean;
  readonly events: readonly OpenMeterCloudEvent[];
}

export interface OpenMeterEmitterOptions {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly source?: string;
  readonly maxBatchSize?: number;
  readonly fetchImpl?: typeof fetch;
  readonly generateId?: () => string;
  readonly now?: () => Date;
}

export class OpenMeterEmitter {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly source: string;
  private readonly maxBatchSize: number;
  private readonly fetchImpl: typeof fetch;
  private readonly generateId: () => string;
  private readonly now: () => Date;

  private readonly queue: OpenMeterCloudEvent[] = [];
  private readonly flushedHistory: OpenMeterCloudEvent[] = [];

  constructor(options: OpenMeterEmitterOptions = {}) {
    this.baseUrl = (options.baseUrl ?? process.env.OPENMETER_BASE_URL ?? '').trim().replace(/\/+$/, '');
    this.apiKey = (options.apiKey ?? process.env.OPENMETER_API_KEY ?? '').trim();
    this.source = options.source ?? 'quant.platform.pay';
    this.maxBatchSize = options.maxBatchSize ?? 100;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.generateId = options.generateId ?? (() => randomUUID());
    this.now = options.now ?? (() => new Date());
  }

  isRemoteConfigured(): boolean {
    return this.baseUrl.length > 0;
  }

  emit(input: OpenMeterEmitInput): OpenMeterCloudEvent {
    const event: OpenMeterCloudEvent = Object.freeze({
      specversion: '1.0',
      id: input.id ?? this.generateId(),
      source: this.source,
      type: input.type,
      subject: input.subject,
      time: input.time ?? this.now().toISOString(),
      data: Object.freeze({ ...input.data }),
    });

    this.queue.push(event);
    return event;
  }

  pendingCount(): number {
    return this.queue.length;
  }

  shouldAutoFlush(): boolean {
    return this.queue.length >= this.maxBatchSize;
  }

  getFlushedEvents(): readonly OpenMeterCloudEvent[] {
    return Object.freeze([...this.flushedHistory]);
  }

  /**
   * Flush all buffered CloudEvents as a single batch.
   * When OPENMETER_BASE_URL is configured, POSTs JSON batch to `/api/v1/events`.
   * On remote transport failure, events stay preserved in the queue (at-least-once).
   */
  async flush(): Promise<OpenMeterFlushResult> {
    if (this.queue.length === 0) {
      return Object.freeze({ flushedCount: 0, deliveredRemote: false, events: Object.freeze([]) });
    }

    const batch = this.queue.slice(0, this.maxBatchSize);

    if (this.isRemoteConfigured()) {
      const headers: Record<string, string> = {
        'content-type': 'application/cloudevents-batch+json',
      };
      if (this.apiKey.length > 0) {
        headers.authorization = `Bearer ${this.apiKey}`;
      }

      const response = await this.fetchImpl(`${this.baseUrl}/api/v1/events`, {
        method: 'POST',
        headers,
        body: JSON.stringify(batch),
      });

      if (!response.ok) {
        throw createPayError(
          `OpenMeter batch ingest failed (HTTP ${response.status})`,
          502,
          'PROVIDER_ERROR',
          { upstreamStatus: response.status },
        );
      }

      this.queue.splice(0, batch.length);
      this.flushedHistory.push(...batch);
      return Object.freeze({
        flushedCount: batch.length,
        deliveredRemote: true,
        events: Object.freeze(batch),
      });
    }

    // Local buffer drain when no remote OpenMeter collector is configured.
    this.queue.splice(0, batch.length);
    this.flushedHistory.push(...batch);
    return Object.freeze({
      flushedCount: batch.length,
      deliveredRemote: false,
      events: Object.freeze(batch),
    });
  }
}
