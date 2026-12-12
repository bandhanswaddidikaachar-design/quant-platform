import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  QuantVoiceWorker,
  assertPermissiveVoiceGraph,
} from '../../services/voice/voice-worker.mjs';

describe('Phase 4 H3 — QuantVoice Worker (Tenant-Scoped Consent, Watermark, Loopback, Permissive Graph)', () => {
  it('blocks non-loopback public binding (0.0.0.0) and denied voice engines (OmniVoice, fish-speech, index-tts)', () => {
    assert.throws(() => new QuantVoiceWorker({ bindHost: '0.0.0.0' }), /VOICE_NON_LOOPBACK_BIND_DENIED/);
    assert.throws(() => assertPermissiveVoiceGraph(['voxcpm', 'OmniVoice']), /VOICE_ENGINE_DENIED/);
    assert.throws(() => assertPermissiveVoiceGraph(['fishaudio/fish-speech']), /VOICE_ENGINE_DENIED/);
    assert.throws(() => assertPermissiveVoiceGraph(['index-tts/index-tts']), /VOICE_ENGINE_DENIED/);
    assert.equal(assertPermissiveVoiceGraph(['voxcpm', 'qwen3-tts', 'qwen3-asr', 'ming-3.0-tts']).ok, true);
  });

  it('enforces tenant-scoped VoiceConsent, blocks public-figure cloning & cross-tenant synthesis/deletion, attaches watermark, and cascades deletion', () => {
    const worker = new QuantVoiceWorker({ bindHost: '127.0.0.1' });
    assert.equal(worker.retainMicAudio, false);

    // Denied without consent
    assert.throws(
      () => worker.synthesize({ engine: 'voxcpm', tenantId: 't-a', ownerId: 'u1', voiceId: 'v1', scope: 'tts', text: 'hello' }),
      /VOICE_CONSENT_REQUIRED/,
    );

    // Public-figure cloning denied
    assert.throws(
      () =>
        worker.registerConsent({
          tenantId: 't-a',
          voiceId: 'v-pub',
          ownerId: 'u1',
          scope: 'clone',
          evidenceRef: 'ev-1',
          isPublicFigure: true,
        }),
      /PUBLIC_FIGURE_IMPERSONATION_DENIED/,
    );

    // Register consent for tenant A
    worker.registerConsent({
      tenantId: 't-a',
      voiceId: 'v1',
      ownerId: 'u1',
      scope: 'tts',
      grantedAt: new Date().toISOString(),
      evidenceRef: 'consent-signed-001',
    });

    // Tenant B with same ownerId/voiceId CANNOT synthesize or delete Tenant A's voice
    assert.throws(
      () => worker.synthesize({ engine: 'voxcpm', tenantId: 't-b', ownerId: 'u1', voiceId: 'v1', scope: 'tts', text: 'hijack' }),
      /VOICE_CONSENT_REQUIRED/,
    );
    worker.deleteVoice({ tenantId: 't-b', ownerId: 'u1', voiceId: 'v1' });
    assert.equal(worker.hasVoiceData({ tenantId: 't-a', ownerId: 'u1', voiceId: 'v1' }), true);

    // Tenant A synthesizes cleanly with watermark
    const out = worker.synthesize({ engine: 'voxcpm', tenantId: 't-a', ownerId: 'u1', voiceId: 'v1', scope: 'tts', text: 'Namaste QuantOS' });
    assert.equal(out.ok, true);
    assert.equal(out.license, 'Apache-2.0');
    assert.equal(out.micAudioRetained, false);
    assert.match(out.watermark, /^[0-9a-f]{64}$/);
    assert.equal(out.provenance.watermarked, true);

    // Tenant A deletion removes embeddings + consent
    worker.deleteVoice({ tenantId: 't-a', ownerId: 'u1', voiceId: 'v1' });
    assert.equal(worker.hasVoiceData({ tenantId: 't-a', ownerId: 'u1', voiceId: 'v1' }), false);
    assert.throws(
      () => worker.synthesize({ engine: 'voxcpm', tenantId: 't-a', ownerId: 'u1', voiceId: 'v1', scope: 'tts', text: 'after delete' }),
      /VOICE_CONSENT_REQUIRED/,
    );
  });
});
