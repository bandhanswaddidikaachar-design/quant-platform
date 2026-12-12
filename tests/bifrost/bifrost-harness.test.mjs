import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBifrostHarness, validateBifrostDeploymentArtifacts } from './bifrost-harness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLATFORM_ROOT = path.resolve(__dirname, '../..');
const COMPOSE_PATH = path.join(PLATFORM_ROOT, 'infra/oci/bifrost/compose.yaml');
const CONFIG_PATH = path.join(PLATFORM_ROOT, 'infra/oci/bifrost/config.json');

const DUMMY_PROVIDER_SECRET = 'sk-DUMMY_TEST_KEY_NOT_REAL_9988776655';

describe('Bifrost OCI sidecar deployment artifacts & SPEC §4.2 invariants', () => {
  let harness;
  let baseUrl = '';
  let upstreamCalls = 0;
  let forceUpstreamError = false;
  let lastUpstreamKey = '';

  before(async () => {
    harness = createBifrostHarness({
      configPath: CONFIG_PATH,
      spineToken: 'spine-test-token',
      virtualKeySecrets: {
        vk_quant_fast_default: DUMMY_PROVIDER_SECRET,
        vk_quant_code_default: DUMMY_PROVIDER_SECRET,
        vk_quant_reason_default: DUMMY_PROVIDER_SECRET,
      },
      tenantBudgetsUsd: {
        'tenant-tight': 0.02,
      },
      tenantCacheOptIn: {
        'tenant-cache-a': true,
        'tenant-cache-b': true,
      },
      upstreamHandler: async ({ alias, providerKey, tenantId, body }) => {
        upstreamCalls += 1;
        lastUpstreamKey = providerKey;
        if (forceUpstreamError) {
          throw new Error(`Vendor 500 upstream failure with leaked key ${providerKey}`);
        }
        if (body.stream) {
          return {
            chunks: [
              { id: 'cmpl_1', object: 'chat.completion.chunk', model: alias, choices: [{ index: 0, delta: { content: 'Hello ' } }] },
              { id: 'cmpl_1', object: 'chat.completion.chunk', model: alias, choices: [{ index: 0, delta: { content: 'QuantOS' }, finish_reason: 'stop' }] },
            ],
          };
        }
        if (alias === 'quant-code') {
          return {
            body: {
              id: 'cmpl_tool',
              model: alias,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      { id: 'call_1', type: 'function', function: { name: 'read_status', arguments: '{"scope":"repo"}' } },
                    ],
                  },
                },
              ],
            },
          };
        }
        return {
          body: {
            id: `cmpl_${upstreamCalls}`,
            model: alias,
            choices: [{ index: 0, message: { role: 'assistant', content: `Reply for ${tenantId} #${upstreamCalls}` } }],
          },
        };
      },
    });
    const info = await harness.listen();
    baseUrl = info.url;
  });

  after(async () => {
    if (harness) await harness.close();
  });

  it('validates compose.yaml and config.json (OSS-only, no public ports, no EE paths, cache off by default)', () => {
    const check = validateBifrostDeploymentArtifacts({ composePath: COMPOSE_PATH, configPath: CONFIG_PATH });
    assert.equal(check.ok, true, `Unexpected violations: ${check.violations.join('; ')}`);
  });

  it('serves only QuantOS aliases on /v1/models and rejects unauthenticated callers', async () => {
    const unauth = await fetch(`${baseUrl}/v1/models`);
    assert.equal(unauth.status, 401);

    const res = await fetch(`${baseUrl}/v1/models`, {
      headers: { authorization: 'Bearer spine-test-token' },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(
      body.data.map((m) => m.id),
      ['quant-fast', 'quant-reason', 'quant-code', 'quant-vision', 'quant-embed'],
    );
  });

  it('preserves SSE streaming delta parity and headers', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer spine-test-token',
        'content-type': 'application/json',
        'x-quant-tenant-id': 'tenant-stream',
      },
      body: JSON.stringify({ model: 'quant-fast', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-quant-model-alias'), 'quant-fast');
    assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/);
    const text = await res.text();
    assert.ok(text.includes('"content":"Hello "'));
    assert.ok(text.includes('data: [DONE]\n\n'));
  });

  it('preserves tool_calls parity and isolates provider keys from client responses and audit logs', async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer spine-test-token',
        'content-type': 'application/json',
        'x-quant-tenant-id': 'tenant-tools',
      },
      body: JSON.stringify({ model: 'quant-code', stream: false, messages: [{ role: 'user', content: 'check' }] }),
    });
    assert.equal(res.status, 200);
    const raw = await res.text();
    assert.equal(lastUpstreamKey, DUMMY_PROVIDER_SECRET);
    assert.equal(raw.includes(DUMMY_PROVIDER_SECRET), false);
    assert.equal(JSON.stringify(harness.auditLog).includes(DUMMY_PROVIDER_SECRET), false);
    const parsed = JSON.parse(raw);
    assert.equal(parsed.choices[0].message.tool_calls[0].function.name, 'read_status');
  });

  it('enforces per-tenant budget caps with 429 TENANT_BUDGET_EXCEEDED and no silent downgrade', async () => {
    const reqInit = {
      method: 'POST',
      headers: {
        authorization: 'Bearer spine-test-token',
        'content-type': 'application/json',
        'x-quant-tenant-id': 'tenant-tight',
      },
      body: JSON.stringify({
        model: 'quant-fast',
        _estimatedCostUsd: 0.015,
        messages: [{ role: 'user', content: 'budget check' }],
      }),
    };
    const first = await fetch(`${baseUrl}/v1/chat/completions`, reqInit);
    assert.equal(first.status, 200);

    const second = await fetch(`${baseUrl}/v1/chat/completions`, reqInit);
    assert.equal(second.status, 429);
    const err = await second.json();
    assert.equal(err.error.code, 'TENANT_BUDGET_EXCEEDED');
    assert.equal(err.error.retryable, false);
  });

  it('keeps semantic cache OFF by default and enforces strict cross-tenant isolation when opted in', async () => {
    // Default tenant (not opted in) -> never gets cache HIT on repeated identical prompt
    const defaultPrompt = { model: 'quant-fast', messages: [{ role: 'user', content: 'identical prompt' }] };
    const r1 = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer spine-test-token', 'content-type': 'application/json', 'x-quant-tenant-id': 'tenant-default' },
      body: JSON.stringify(defaultPrompt),
    });
    const r2 = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer spine-test-token', 'content-type': 'application/json', 'x-quant-tenant-id': 'tenant-default' },
      body: JSON.stringify(defaultPrompt),
    });
    assert.equal(r1.headers.get('x-quant-cache'), 'MISS');
    assert.equal(r2.headers.get('x-quant-cache'), 'MISS');

    // Opted-in Tenant A caches response, Tenant A hits cache, Tenant B MUST MISS and never see Tenant A's data
    const secretPrompt = { model: 'quant-fast', messages: [{ role: 'user', content: 'private quarterly revenue' }] };
    const a1 = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer spine-test-token', 'content-type': 'application/json', 'x-quant-tenant-id': 'tenant-cache-a', 'x-quant-workspace-id': 'ws-1' },
      body: JSON.stringify(secretPrompt),
    });
    const a1Body = await a1.json();
    assert.equal(a1.headers.get('x-quant-cache'), 'MISS');

    const a2 = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer spine-test-token', 'content-type': 'application/json', 'x-quant-tenant-id': 'tenant-cache-a', 'x-quant-workspace-id': 'ws-1' },
      body: JSON.stringify(secretPrompt),
    });
    const a2Body = await a2.json();
    assert.equal(a2.headers.get('x-quant-cache'), 'HIT');
    assert.equal(a2Body.choices[0].message.content, a1Body.choices[0].message.content);

    const b1 = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer spine-test-token', 'content-type': 'application/json', 'x-quant-tenant-id': 'tenant-cache-b', 'x-quant-workspace-id': 'ws-1' },
      body: JSON.stringify(secretPrompt),
    });
    const b1Body = await b1.json();
    assert.equal(b1.headers.get('x-quant-cache'), 'MISS');
    assert.notEqual(b1Body.choices[0].message.content, a1Body.choices[0].message.content);
    assert.equal(b1Body.choices[0].message.content.includes('tenant-cache-a'), false);
  });

  it('redacts raw upstream failures and embedded provider keys into UPSTREAM_UNAVAILABLE', async () => {
    forceUpstreamError = true;
    try {
      const res = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer spine-test-token',
          'content-type': 'application/json',
          'x-quant-tenant-id': 'tenant-err',
        },
        body: JSON.stringify({ model: 'quant-reason', messages: [{ role: 'user', content: 'fail' }] }),
      });
      assert.equal(res.status, 503);
      const text = await res.text();
      assert.equal(text.includes(DUMMY_PROVIDER_SECRET), false);
      assert.equal(text.includes('Vendor 500'), false);
      const err = JSON.parse(text);
      assert.equal(err.error.code, 'UPSTREAM_UNAVAILABLE');
      assert.equal(err.error.retryable, true);
    } finally {
      forceUpstreamError = false;
    }
  });
});
