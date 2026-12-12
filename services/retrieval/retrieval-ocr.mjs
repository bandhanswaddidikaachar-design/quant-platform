import { createHash } from 'node:crypto';

export const OCR_ENGINES = Object.freeze({
  primary: { name: 'PaddleOCR', version: '3.8.0', license: 'Apache-2.0' },
  escalated: { name: 'GLM-OCR', version: '0.1.5', license: 'Apache-2.0' },
});

export function runOcrPipeline(pageInput) {
  if (pageInput.digitalText && pageInput.digitalText.trim().length > 0) {
    return {
      text: pageInput.digitalText,
      engine: 'digital-text-extract',
      confidence: 1.0,
      lowConfidence: false,
      escalated: false,
    };
  }
  const primaryConf = typeof pageInput.paddleConfidence === 'number' ? pageInput.paddleConfidence : 0.92;
  if (primaryConf >= 0.8) {
    return {
      text: pageInput.paddleText ?? '',
      engine: `${OCR_ENGINES.primary.name}@${OCR_ENGINES.primary.version}`,
      confidence: primaryConf,
      lowConfidence: false,
      escalated: false,
    };
  }
  const escalatedConf = typeof pageInput.glmConfidence === 'number' ? pageInput.glmConfidence : 0.78;
  return {
    text: pageInput.glmText ?? pageInput.paddleText ?? '',
    engine: `${OCR_ENGINES.escalated.name}@${OCR_ENGINES.escalated.version}`,
    confidence: escalatedConf,
    lowConfidence: escalatedConf < 0.85,
    escalated: true,
  };
}

/**
 * First-party replaceable `RetrievalEngine` sidecar adapter (SPEC §8, PLAN §5.2 H1).
 * Supports comparing `ragflow` (Apache-2.0) vs `ultrarag` (Apache-2.0) on identical corpora.
 */
export class RetrievalEngineAdapter {
  constructor(engineName, options = {}) {
    if (!['ragflow', 'ultrarag'].includes(engineName)) {
      throw new Error(`Unsupported retrieval sidecar "${engineName}" (allowed: ragflow | ultrarag)`);
    }
    this.engineName = engineName;
    this.license = 'Apache-2.0';
    this.docs = new Map();
    this.chunks = [];
    this.queryCache = new Map();
    this.now = options.now ?? (() => Date.now());
  }

  ingest({ tenantId, workspaceId, orgId = null, docId, fileName, pages }) {
    if (!tenantId || !workspaceId || !docId) {
      throw new Error('SCOPE_REQUIRED: tenantId, workspaceId, and docId are mandatory');
    }
    const ingestedAt = new Date(this.now()).toISOString();
    const docKey = `${tenantId}::${workspaceId}::${docId}`;
    const docChunks = [];

    for (const p of pages) {
      const ocr = runOcrPipeline(p);
      const paragraphs = ocr.text
        .split(/\n{2,}/)
        .map((s) => s.trim())
        .filter(Boolean);
      paragraphs.forEach((paraText, idx) => {
        const chunk = {
          chunkId: `${docId}:p${p.page}:para${idx + 1}`,
          docId,
          fileName,
          tenantId,
          workspaceId,
          orgId,
          page: p.page,
          paragraph: idx + 1,
          text: paraText,
          textSha256: createHash('sha256').update(paraText, 'utf8').digest('hex'),
          ocrEngine: ocr.engine,
          lowConfidence: ocr.lowConfidence,
          ingestedAt,
        };
        docChunks.push(chunk);
        this.chunks.push(chunk);
      });
    }

    this.docs.set(docKey, { docId, fileName, tenantId, workspaceId, orgId, ingestedAt, chunkCount: docChunks.length });
    this.queryCache.clear();
    return { docId, chunkCount: docChunks.length, ingestedAt };
  }

  query({ tenantId, workspaceId, orgId = null, question }) {
    if (!tenantId || !workspaceId) {
      throw new Error('SCOPE_REQUIRED: tenantId and workspaceId are mandatory');
    }
    const cacheKey = `${tenantId}::${orgId ?? ''}::${workspaceId}::${question.toLowerCase()}`;
    if (this.queryCache.has(cacheKey)) return structuredClone(this.queryCache.get(cacheKey));

    const terms = question
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3);

    const matches = this.chunks.filter((c) => {
      if (c.tenantId !== tenantId || c.workspaceId !== workspaceId || (c.orgId ?? null) !== (orgId ?? null)) {
        return false;
      }
      const hay = c.text.toLowerCase();
      return terms.some((t) => hay.includes(t));
    });

    const result =
      matches.length === 0
        ? { engine: this.engineName, unanswerable: true, claims: [], citations: [] }
        : {
            engine: this.engineName,
            unanswerable: false,
            claims: matches.map((m) => ({
              text: m.text,
              citation: {
                docId: m.docId,
                fileName: m.fileName,
                page: m.page,
                paragraph: m.paragraph,
                textSha256: m.textSha256,
                ocrEngine: m.ocrEngine,
                lowConfidence: m.lowConfidence,
              },
            })),
            citations: matches.map((m) => ({
              docId: m.docId,
              fileName: m.fileName,
              page: m.page,
              paragraph: m.paragraph,
              textSha256: m.textSha256,
              ocrEngine: m.ocrEngine,
              lowConfidence: m.lowConfidence,
            })),
          };

    this.queryCache.set(cacheKey, structuredClone(result));
    return result;
  }

  deleteDocument({ tenantId, workspaceId, docId }) {
    const docKey = `${tenantId}::${workspaceId}::${docId}`;
    if (!this.docs.has(docKey)) return false;
    this.docs.delete(docKey);
    this.chunks = this.chunks.filter(
      (c) => !(c.tenantId === tenantId && c.workspaceId === workspaceId && c.docId === docId),
    );
    for (const k of [...this.queryCache.keys()]) {
      if (k.startsWith(`${tenantId}::`) && k.includes(`::${workspaceId}::`)) {
        this.queryCache.delete(k);
      }
    }
    return true;
  }
}
