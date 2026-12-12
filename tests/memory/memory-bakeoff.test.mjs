import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TenantScopedMemoryStore,
  runMemoryBakeoff,
  runTenTestIsolationMatrix,
} from '../../services/memory-bakeoff/bakeoff.mjs';

describe('Phase 4 G3 — Memory 10-Test Tenant Isolation Bake-off', () => {
  it('verifies in-house authoritative baseline passes 10/10 and honestly marks external sidecars as pending OCI bake-off', () => {
    const { results, pendingVendors, recommendation } = runMemoryBakeoff();
    assert.equal(results.length, 1);
    assert.equal(results[0].candidate, 'in-house-pgvector');
    assert.equal(results[0].passed, 10);
    assert.equal(results[0].allPassed, true);
    assert.equal(pendingVendors.length, 2);
    assert.equal(pendingVendors.every((v) => v.liveVendorExecuted === false), true);
    assert.match(recommendation, /in-house-pgvector authoritative/i);
  });

  it('catches a leaky candidate failing cross-tenant cache isolation (proves matrix is real)', () => {
    const leaky = new TenantScopedMemoryStore('leaky-vendor', { simulateCrossTenantCacheLeak: true });
    const res = runTenTestIsolationMatrix(leaky);
    assert.equal(res.allPassed, false);
    assert.ok(res.checks.some((c) => c.id === '6-cache-tenant-isolation' && c.pass === false));
  });
});
