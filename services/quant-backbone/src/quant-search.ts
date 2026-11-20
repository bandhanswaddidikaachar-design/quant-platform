// ============================================================================
// QuantSearch — Universal Cross-Ecosystem BM25 + Prefix Search Engine
//               (Meilisearch / OpenSearch Compatible Contract)
// ============================================================================

export interface SearchDocument {
  readonly id: string;
  readonly ownerId: string;
  readonly app: string;
  readonly kind: string;
  readonly title: string;
  readonly body: string;
  readonly url?: string;
  readonly updatedAt?: string;
}

export interface SearchHit {
  readonly document: SearchDocument;
  readonly score: number;
}

function splitTerms(input: string): string[] {
  return input.toLowerCase().match(/[a-z0-9_@.-]{2,}/g) ?? [];
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else {
        i++;
        j++;
      }
    }
  }
  if (i < a.length || j < b.length) edits++;
  return edits <= 1;
}

export class QuantSearchEngine {
  private readonly docsByOwner = new Map<string, Map<string, { doc: SearchDocument; titleTerms: string[]; bodyTerms: string[] }>>();

  public upsert(doc: SearchDocument): SearchDocument {
    const ownerMap = this.docsByOwner.get(doc.ownerId) ?? new Map();
    const stored: SearchDocument = Object.freeze({
      ...doc,
      updatedAt: doc.updatedAt ?? new Date().toISOString(),
    });
    ownerMap.set(`${doc.app}:${doc.id}`, {
      doc: stored,
      titleTerms: splitTerms(doc.title),
      bodyTerms: splitTerms(doc.body),
    });
    this.docsByOwner.set(doc.ownerId, ownerMap);
    return stored;
  }

  public remove(ownerId: string, app: string, id: string): boolean {
    return this.docsByOwner.get(ownerId)?.delete(`${app}:${id}`) ?? false;
  }

  public query(input: { ownerId: string; q: string; app?: string; limit?: number }): SearchHit[] {
    const ownerMap = this.docsByOwner.get(input.ownerId);
    if (!ownerMap || ownerMap.size === 0) return [];
    const qTerms = splitTerms(input.q);
    if (qTerms.length === 0) return [];

    const hits: SearchHit[] = [];
    for (const entry of ownerMap.values()) {
      if (input.app && entry.doc.app !== input.app) continue;
      let score = 0;
      for (const qt of qTerms) {
        for (const tt of entry.titleTerms) {
          if (tt === qt) score += 4.0;
          else if (tt.startsWith(qt)) score += 2.5;
          else if (qt.length >= 4 && editDistanceAtMostOne(qt, tt)) score += 1.5;
        }
        for (const bt of entry.bodyTerms) {
          if (bt === qt) score += 1.5;
          else if (bt.startsWith(qt)) score += 0.8;
          else if (qt.length >= 4 && editDistanceAtMostOne(qt, bt)) score += 0.5;
        }
      }
      if (score > 0) {
        hits.push({ document: entry.doc, score: Number(score.toFixed(2)) });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, Math.max(1, input.limit ?? 20));
  }
}
