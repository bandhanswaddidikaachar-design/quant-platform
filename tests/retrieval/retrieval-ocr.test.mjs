import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RetrievalEngineAdapter, runOcrPipeline } from '../../services/retrieval/retrieval-ocr.mjs';

describe('Phase 4 H1 — Retrieval Sidecar Bake-off (RAGFlow vs UltraRAG) & OCR Pipeline', () => {
  it('runs identical corpus on ragflow and ultrarag with page+paragraph citations, tenant denial, and cascading deletion', () => {
    for (const engine of ['ragflow', 'ultrarag']) {
      const adapter = new RetrievalEngineAdapter(engine);
      adapter.ingest({
        tenantId: 't-a',
        workspaceId: 'ws-1',
        docId: 'doc-policy',
        fileName: 'security-policy.pdf',
        pages: [
          { page: 1, digitalText: 'Overview section.\n\nAll AI traffic routes through ai.quantrinity.in.' },
          { page: 2, paddleConfidence: 0.62, paddleText: 'blurry scan', glmConfidence: 0.79, glmText: 'Scanned clause about retention.' },
        ],
      });

      const hit = adapter.query({ tenantId: 't-a', workspaceId: 'ws-1', question: 'quantrinity traffic' });
      assert.equal(hit.unanswerable, false);
      assert.equal(hit.citations[0].fileName, 'security-policy.pdf');
      assert.equal(hit.citations[0].page, 1);
      assert.equal(hit.citations[0].paragraph, 2);

      // Low-confidence OCR escalation is explicitly labeled in citation
      const ocrHit = adapter.query({ tenantId: 't-a', workspaceId: 'ws-1', question: 'retention' });
      assert.equal(ocrHit.unanswerable, false);
      assert.match(ocrHit.citations[0].ocrEngine, /^GLM-OCR/);
      assert.equal(ocrHit.citations[0].lowConfidence, true);

      // Second tenant cannot read
      const cross = adapter.query({ tenantId: 't-b', workspaceId: 'ws-1', question: 'quantrinity' });
      assert.equal(cross.unanswerable, true);
      assert.equal(cross.citations.length, 0);

      // Cascade deletion removes chunks & cached queries
      assert.equal(adapter.deleteDocument({ tenantId: 't-a', workspaceId: 'ws-1', docId: 'doc-policy' }), true);
      const afterDel = adapter.query({ tenantId: 't-a', workspaceId: 'ws-1', question: 'quantrinity traffic' });
      assert.equal(afterDel.unanswerable, true);
    }
  });

  it('uses PaddleOCR for high-confidence scans and escalates to GLM-OCR on low confidence', () => {
    const high = runOcrPipeline({ page: 1, paddleConfidence: 0.94, paddleText: 'Clear scan' });
    assert.match(high.engine, /^PaddleOCR/);
    assert.equal(high.escalated, false);
    assert.equal(high.lowConfidence, false);

    const low = runOcrPipeline({ page: 1, paddleConfidence: 0.55, paddleText: 'blur', glmConfidence: 0.81, glmText: 'Escalated text' });
    assert.match(low.engine, /^GLM-OCR/);
    assert.equal(low.escalated, true);
    assert.equal(low.lowConfidence, true);
  });
});
