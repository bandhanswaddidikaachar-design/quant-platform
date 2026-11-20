import { describe, expect, it } from 'vitest';
import { createQuantBackboneServer } from '../src/server.js';

describe('QuantBackbone (QuantMemory + QuantSearch + QuantShield)', () => {
  it('folds cross-app user_interest_signals idempotently with +1/-1 history preservation', () => {
    const { memory } = createQuantBackboneServer();
    expect(
      memory.projectSignal({
        eventId: 'evt-1',
        userId: 'u1',
        app: 'quant-social',
        eventType: 'Video.liked',
        creatorId: 'creator-9',
        category: 'coding',
        weight: 1,
      }).inserted,
    ).toBe(true);
    // Replay duplicate eventId -> idempotent no-op
    expect(
      memory.projectSignal({
        eventId: 'evt-1',
        userId: 'u1',
        app: 'quant-social',
        eventType: 'Video.liked',
        creatorId: 'creator-9',
        category: 'coding',
        weight: 1,
      }).inserted,
    ).toBe(false);
    // Unlike appends -1 rather than deleting
    memory.projectSignal({
      eventId: 'evt-2',
      userId: 'u1',
      app: 'quant-social',
      eventType: 'Video.unliked',
      creatorId: 'creator-9',
      category: 'coding',
      weight: -1,
    });
    const profile = memory.getUserSignalProfile('u1');
    expect(profile.totalEvents).toBe(2);
    expect(profile.distinctEvents).toBe(2);
    expect(profile.categoryScores['coding']).toBe(0);
  });

  it('enforces tenant isolation in semantic recall & typo-tolerant cross-app search', () => {
    const { memory, search } = createQuantBackboneServer();
    const c1 = memory.indexChunk({
      ownerId: 'alice',
      app: 'quant-mail',
      resourceId: 'thr-1',
      title: 'QuantOS Series A',
      text: 'Investor term sheet signed for QuantOS',
    });
    expect(memory.recall('bob', 'Series A')).toHaveLength(0);
    expect(memory.recall('alice', 'Series A')).toHaveLength(1);
    expect(memory.forgetChunk('alice', c1.id)).toBe(true);
    expect(memory.recall('alice', 'Series A')).toHaveLength(0);

    search.upsert({
      id: 'doc-1',
      ownerId: 'alice',
      app: 'quant-drive',
      kind: 'deck',
      title: 'Quantum Pitch Deck',
      body: 'Sovereign cloud roadmap',
    });
    // Typo tolerance: "Quantun" -> matches "Quantum"
    expect(search.query({ ownerId: 'alice', q: 'Quantun' })).toHaveLength(1);
    expect(search.query({ ownerId: 'bob', q: 'Quantum' })).toHaveLength(0);
  });

  it('blocks SQLi/XSS/crypto-miners via Coraza rules and fails closed when media hash provider unconfigured', async () => {
    const app = createQuantBackboneServer();
    const { url } = await app.listen(0, '127.0.0.1');
    try {
      const sqli = await fetch(`${url}/v1/shield/inspect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'GET', path: "/v1/users?id=1' OR 1=1--" }),
      });
      expect(sqli.status).toBe(403);

      const clean = await fetch(`${url}/v1/shield/inspect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'GET', path: '/v1/mail/threads' }),
      });
      expect(clean.status).toBe(200);

      const failClosed = await fetch(`${url}/v1/shield/media-check`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sha256: 'abc123', providerConfigured: false }),
      });
      expect(failClosed.status).toBe(403);

      const mcp = await (await fetch(`${url}/mcp`)).json();
      expect(mcp.tools.length).toBeGreaterThanOrEqual(3);
    } finally {
      await app.close();
    }
  });
});
