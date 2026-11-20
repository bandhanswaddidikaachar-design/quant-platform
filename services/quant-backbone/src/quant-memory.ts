// ============================================================================
// QuantMemory — Cross-App Semantic Brain & Transactional Interest Signal Graph
// ============================================================================
import { randomUUID } from 'node:crypto';

export interface InterestSignalInput {
  readonly eventId: string;
  readonly userId: string;
  readonly app: string;
  readonly eventType: string;
  readonly creatorId?: string;
  readonly category: string;
  readonly weight: number;
  readonly occurredAt?: string;
}

export interface InterestSignalRecord extends InterestSignalInput {
  readonly occurredAt: string;
}

export interface SemanticChunkInput {
  readonly ownerId: string;
  readonly app: string;
  readonly resourceId: string;
  readonly title: string;
  readonly text: string;
  readonly tags?: readonly string[];
}

export interface SemanticChunk extends SemanticChunkInput {
  readonly id: string;
  readonly tags: readonly string[];
  readonly tokens: ReadonlyMap<string, number>;
  readonly indexedAt: string;
}

export interface SignalProfile {
  readonly userId: string;
  readonly totalEvents: number;
  readonly distinctEvents: number;
  readonly categoryScores: Readonly<Record<string, number>>;
  readonly creatorScores: Readonly<Record<string, number>>;
}

function tokenize(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const words = text.toLowerCase().match(/[a-z0-9_@.-]{2,}/g) ?? [];
  for (const w of words) {
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return counts;
}

function cosineSimilarity(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [k, v] of a) {
    normA += v * v;
    const bv = b.get(k);
    if (bv !== undefined) dot += v * bv;
  }
  for (const v of b.values()) normB += v * v;
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export class QuantMemoryEngine {
  private readonly seenEventIds = new Set<string>();
  private readonly signalsByUser = new Map<string, InterestSignalRecord[]>();
  private readonly chunksByOwner = new Map<string, Map<string, SemanticChunk>>();

  /**
   * Append-only idempotent interest signal folding (UNIQUE eventId, Law 2:
   * unlikes append weight -1 rather than deleting history).
   */
  public projectSignal(input: InterestSignalInput): { inserted: boolean; record?: InterestSignalRecord } {
    const eventId = input.eventId.trim();
    if (!eventId) throw new Error('eventId is required');
    if (this.seenEventIds.has(eventId)) {
      return { inserted: false };
    }
    const record: InterestSignalRecord = Object.freeze({
      eventId,
      userId: input.userId.trim(),
      app: input.app.trim(),
      eventType: input.eventType.trim(),
      creatorId: input.creatorId?.trim(),
      category: input.category.trim().toLowerCase(),
      weight: input.weight,
      occurredAt: input.occurredAt ?? new Date().toISOString(),
    });
    this.seenEventIds.add(eventId);
    const list = this.signalsByUser.get(record.userId) ?? [];
    list.push(record);
    this.signalsByUser.set(record.userId, list);
    return { inserted: true, record };
  }

  public getUserSignalProfile(userId: string): SignalProfile {
    const list = this.signalsByUser.get(userId) ?? [];
    const categoryScores: Record<string, number> = {};
    const creatorScores: Record<string, number> = {};
    for (const s of list) {
      categoryScores[s.category] = (categoryScores[s.category] ?? 0) + s.weight;
      if (s.creatorId) {
        creatorScores[s.creatorId] = (creatorScores[s.creatorId] ?? 0) + s.weight;
      }
    }
    return {
      userId,
      totalEvents: list.length,
      distinctEvents: new Set(list.map((s) => s.eventId)).size,
      categoryScores,
      creatorScores,
    };
  }

  public indexChunk(input: SemanticChunkInput): SemanticChunk {
    const ownerChunks = this.chunksByOwner.get(input.ownerId) ?? new Map<string, SemanticChunk>();
    const id = `mem_${randomUUID()}`;
    const combined = `${input.title} ${input.text} ${(input.tags ?? []).join(' ')}`;
    const chunk: SemanticChunk = {
      id,
      ownerId: input.ownerId,
      app: input.app,
      resourceId: input.resourceId,
      title: input.title,
      text: input.text,
      tags: [...(input.tags ?? [])],
      tokens: tokenize(combined),
      indexedAt: new Date().toISOString(),
    };
    ownerChunks.set(id, chunk);
    this.chunksByOwner.set(input.ownerId, ownerChunks);
    return chunk;
  }

  public recall(ownerId: string, query: string, limit = 10): Array<{ chunk: Omit<SemanticChunk, 'tokens'>; score: number }> {
    const ownerChunks = this.chunksByOwner.get(ownerId);
    if (!ownerChunks || ownerChunks.size === 0) return [];
    const qTokens = tokenize(query);
    const results: Array<{ chunk: Omit<SemanticChunk, 'tokens'>; score: number }> = [];
    for (const c of ownerChunks.values()) {
      const score = cosineSimilarity(qTokens, c.tokens);
      if (score > 0) {
        const { tokens: _omit, ...publicChunk } = c;
        results.push({ chunk: publicChunk, score: Number(score.toFixed(4)) });
      }
    }
    results.sort((a, b) => b.score - a.score);
    return results.slice(0, Math.max(1, limit));
  }

  public forgetChunk(ownerId: string, chunkId: string): boolean {
    const ownerChunks = this.chunksByOwner.get(ownerId);
    if (!ownerChunks) return false;
    return ownerChunks.delete(chunkId);
  }
}
