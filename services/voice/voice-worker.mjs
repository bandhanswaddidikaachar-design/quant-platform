import { createHash } from 'node:crypto';

export const ALLOWED_VOICE_ENGINES = Object.freeze({
  voxcpm: { repo: 'OpenBMB/VoxCPM', license: 'Apache-2.0', kind: 'tts' },
  'qwen3-tts': { repo: 'QwenLM/Qwen3-TTS', license: 'Apache-2.0', kind: 'tts' },
  'qwen3-asr': { repo: 'QwenLM/Qwen3-ASR', license: 'Apache-2.0', kind: 'asr' },
  'ming-3.0-tts': { repo: 'inclusionAI/Ming-3.0-tts', license: 'MIT', kind: 'tts' },
});

export const DENIED_VOICE_ENGINES = Object.freeze([
  'omnivoice',
  'fish-speech',
  'fishaudio/fish-speech',
  'index-tts',
  'index-tts/index-tts',
]);

const PRIVATE_BIND_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export function assertPermissiveVoiceGraph(declaredEngines) {
  const denied = [];
  for (const raw of declaredEngines) {
    const norm = String(raw).toLowerCase();
    if (DENIED_VOICE_ENGINES.some((d) => norm.includes(d))) {
      denied.push(raw);
    }
  }
  if (denied.length > 0) {
    throw new Error(`VOICE_ENGINE_DENIED: non-commercial/NOASSERTION voice engines forbidden: ${denied.join(', ')}`);
  }
  return { ok: true, checked: declaredEngines.length };
}

/**
 * First-party QuantVoice shared worker (SPEC §10, PLAN §5.2 H3):
 * - Loopback/private bind only (rejects 0.0.0.0 public exposure).
 * - Strictly tenant-scoped VoiceConsent (tenantId + ownerId + voiceId + scope).
 * - Blocks public-figure impersonation on cloning.
 * - Attaches deterministic watermark & provenance metadata; mic retention OFF by default.
 */
export class QuantVoiceWorker {
  constructor(options = {}) {
    const bindHost = options.bindHost ?? '127.0.0.1';
    if (!PRIVATE_BIND_HOSTS.has(bindHost) && !/^10\.\d+\.\d+\.\d+$/.test(bindHost)) {
      throw new Error(`VOICE_NON_LOOPBACK_BIND_DENIED: voice worker must bind to loopback or private network (got ${bindHost})`);
    }
    this.bindHost = bindHost;
    this.retainMicAudio = Boolean(options.retainMicAudio ?? false);
    this.consents = new Map();
    this.voiceEmbeddings = new Map();
    this.now = options.now ?? (() => Date.now());
  }

  registerConsent(consent) {
    if (
      !consent ||
      !consent.tenantId ||
      !consent.voiceId ||
      !consent.ownerId ||
      !['tts', 'clone', 'dub'].includes(consent.scope) ||
      !consent.evidenceRef
    ) {
      throw new Error('INVALID_CONSENT_RECORD: tenantId, ownerId, voiceId, scope, and evidenceRef are required');
    }
    if (consent.isPublicFigure === true && consent.scope === 'clone') {
      throw new Error('PUBLIC_FIGURE_IMPERSONATION_DENIED');
    }
    const key = `${consent.tenantId}::${consent.ownerId}::${consent.voiceId}::${consent.scope}`;
    this.consents.set(key, consent);
    this.voiceEmbeddings.set(`${consent.tenantId}::${consent.ownerId}::${consent.voiceId}`, {
      tenantId: consent.tenantId,
      voiceId: consent.voiceId,
      ownerId: consent.ownerId,
      referenceSha256: createHash('sha256').update(consent.evidenceRef).digest('hex'),
    });
    return consent;
  }

  synthesize({ engine, tenantId, ownerId, voiceId, scope = 'tts', text }) {
    if (!tenantId) {
      throw new Error('VOICE_TENANT_REQUIRED: tenantId is mandatory');
    }
    assertPermissiveVoiceGraph([engine]);
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_VOICE_ENGINES, engine)) {
      throw new Error(`VOICE_ENGINE_UNKNOWN: ${engine}`);
    }
    const key = `${tenantId}::${ownerId}::${voiceId}::${scope}`;
    const consent = this.consents.get(key);
    if (!consent) {
      throw new Error(`VOICE_CONSENT_REQUIRED: missing consent for tenant=${tenantId} voice=${voiceId} scope=${scope}`);
    }
    if (consent.expiresAt && Date.parse(consent.expiresAt) <= this.now()) {
      throw new Error(`VOICE_CONSENT_EXPIRED: consent for voice=${voiceId} expired`);
    }

    const watermark = createHash('sha256')
      .update(`quantvoice:v1:${tenantId}:${engine}:${ownerId}:${voiceId}:${scope}:${text}`)
      .digest('hex');

    return {
      ok: true,
      tenantId,
      engine,
      license: ALLOWED_VOICE_ENGINES[engine].license,
      voiceId,
      scope,
      micAudioRetained: this.retainMicAudio,
      watermark,
      provenance: {
        watermarked: true,
        consentEvidenceRef: consent.evidenceRef,
        generatedBy: ALLOWED_VOICE_ENGINES[engine].repo,
      },
    };
  }

  deleteVoice({ tenantId, ownerId, voiceId }) {
    if (!tenantId) {
      throw new Error('VOICE_TENANT_REQUIRED: tenantId is mandatory');
    }
    this.voiceEmbeddings.delete(`${tenantId}::${ownerId}::${voiceId}`);
    for (const k of [...this.consents.keys()]) {
      if (k.startsWith(`${tenantId}::${ownerId}::${voiceId}::`)) this.consents.delete(k);
    }
    return true;
  }

  hasVoiceData({ tenantId, ownerId, voiceId }) {
    if (!tenantId) return false;
    return this.voiceEmbeddings.has(`${tenantId}::${ownerId}::${voiceId}`);
  }
}
