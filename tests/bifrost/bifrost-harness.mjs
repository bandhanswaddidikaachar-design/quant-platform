import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}/,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/i,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bghp_[A-Za-z0-9_]{36,}\b/,
];

export function loadBifrostConfig(configPath) {
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

export function validateBifrostDeploymentArtifacts({ composePath, configPath }) {
  const composeRaw = fs.readFileSync(composePath, 'utf8');
  const config = loadBifrostConfig(configPath);
  const violations = [];

  if (/^\s*ports\s*:/m.test(composeRaw)) {
    violations.push('compose.yaml must not publish host ports (spine-only ingress required)');
  }
  if (/0\.0\.0\.0:\d+/.test(composeRaw)) {
    violations.push('compose.yaml binds public 0.0.0.0 port');
  }
  if (/maximhq\/bifrost:[^\s]*ent-/i.test(composeRaw)) {
    violations.push('compose.yaml references commercial ent- Bifrost image');
  }
  if (/maximhq\/bifrost:latest\b/i.test(composeRaw)) {
    violations.push('compose.yaml uses floating :latest tag');
  }
  if (!/maximhq\/bifrost@sha256:[a-f0-9]{64}/.test(composeRaw)) {
    violations.push('compose.yaml must pin maximhq/bifrost by immutable @sha256 digest');
  }
  if (/(?:^|\/)(?:ee|enterprise)(?:\/|$)/im.test(composeRaw)) {
    violations.push('compose.yaml references forbidden ee/ or enterprise/ path');
  }
  if (!/read_only:\s*true/.test(composeRaw) || !/no-new-privileges:true/.test(composeRaw)) {
    violations.push('compose.yaml missing container hardening flags');
  }
  if (/quant-spine-egress/.test(composeRaw)) {
    violations.push('compose.yaml must keep Bifrost on dedicated internal network only');
  }
  for (const pat of SECRET_PATTERNS) {
    if (pat.test(composeRaw) || pat.test(JSON.stringify(config))) {
      violations.push(`secret pattern matched in Bifrost artifacts: ${pat}`);
    }
  }
  if (config.runtime?.edition !== 'oss' || config.runtime?.enterpriseFeaturesEnabled !== false) {
    violations.push('config.json must lock edition=oss and enterpriseFeaturesEnabled=false');
  }
  if (config.runtime?.accountPoolingAllowed !== false) {
    violations.push('config.json must disable accountPoolingAllowed (ADR-027)');
  }
  if (config.semanticCache?.enabled !== false) {
    violations.push('config.json must keep semanticCache.enabled=false by default');
  }
  if (config.logging?.scrubPromptContent !== true) {
    violations.push('config.json must set logging.scrubPromptContent=true');
  }
  for (const alias of ['quant-fast', 'quant-reason', 'quant-code', 'quant-vision', 'quant-embed']) {
    const r = config.routes?.[alias];
    if (!r?.virtualKeyId) {
      violations.push(`config.json missing required route/virtualKeyId for ${alias}`);
    }
    if (r?.licenseClass && !['permissive-oss', 'self-hosted'].includes(r.licenseClass)) {
      violations.push(`config.json route ${alias} uses non-permissive licenseClass "${r.licenseClass}"`);
    }
  }

  return { ok: violations.length === 0, violations, config };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload, headers = {}) {
  const raw = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(raw),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(raw);
}

/**
 * Local loopback Bifrost sidecar harness exercising SPEC §4.2 invariants:
 * virtual-key vault lookup, streaming SSE parity, tool-call parity,
 * strict per-tenant budgets, zero-leak error redaction, and tenant-scoped semantic cache.
 */
export function createBifrostHarness({
  configPath,
  spineToken = 'spine-internal-token',
  virtualKeySecrets = {},
  tenantBudgetsUsd = {},
  tenantCacheOptIn = {},
  upstreamHandler,
}) {
  const config = loadBifrostConfig(configPath);
  const spendByTenant = new Map();
  const cache = new Map();
  const auditLog = [];

  const server = createServer(async (req, res) => {
    const requestId =
      typeof req.headers['x-request-id'] === 'string' && req.headers['x-request-id']
        ? req.headers['x-request-id']
        : `req_${randomUUID()}`;
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;

    if (req.method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, { ok: true, edition: 'oss' }, { 'X-Quant-Request-Id': requestId });
    }

    const auth = req.headers.authorization;
    if (auth !== `Bearer ${spineToken}`) {
      return sendJson(
        res,
        401,
        { error: { code: 'POLICY_DENIED', message: 'Spine authorization required.', retryable: false, request_id: requestId } },
        { 'X-Quant-Request-Id': requestId },
      );
    }

    if (req.method === 'GET' && pathname === '/v1/models') {
      return sendJson(
        res,
        200,
        {
          object: 'list',
          data: Object.keys(config.routes).map((id) => ({ id, object: 'model', owned_by: 'quantos' })),
        },
        { 'X-Quant-Request-Id': requestId },
      );
    }

    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      const body = await readBody(req);
      const alias = body.model;
      const route = config.routes[alias];
      const tenantId = String(req.headers['x-quant-tenant-id'] ?? '');
      const workspaceId = String(req.headers['x-quant-workspace-id'] ?? 'default');

      if (!tenantId) {
        return sendJson(
          res,
          401,
          { error: { code: 'POLICY_DENIED', message: 'Tenant identity missing.', retryable: false, request_id: requestId } },
          { 'X-Quant-Request-Id': requestId },
        );
      }
      if (!route) {
        return sendJson(
          res,
          403,
          { error: { code: 'MODEL_NOT_ENTITLED', message: 'Requested model alias is not entitled.', retryable: false, request_id: requestId } },
          { 'X-Quant-Request-Id': requestId },
        );
      }

      const cap = tenantBudgetsUsd[tenantId] ?? route.dailyBudgetUsd;
      const spent = spendByTenant.get(tenantId) ?? 0;
      const estimatedCostUsd = typeof body._estimatedCostUsd === 'number' ? body._estimatedCostUsd : 0.01;
      if (spent + estimatedCostUsd > cap) {
        auditLog.push({ requestId, tenantId, workspaceId, alias, outcome: 'TENANT_BUDGET_EXCEEDED' });
        return sendJson(
          res,
          429,
          {
            error: {
              code: 'TENANT_BUDGET_EXCEEDED',
              message: 'Tenant budget exceeded for this period.',
              retryable: false,
              request_id: requestId,
            },
          },
          { 'X-Quant-Request-Id': requestId, 'X-Quant-Model-Alias': alias },
        );
      }

      const promptDigest = createHash('sha256').update(JSON.stringify(body.messages ?? [])).digest('hex');
      const cacheEnabled = Boolean(config.semanticCache?.enabled) || Boolean(tenantCacheOptIn[tenantId]);
      const cacheKey = `${tenantId}::${workspaceId}::${alias}::${promptDigest}`;

      if (cacheEnabled && !body.stream && cache.has(cacheKey)) {
        const hit = cache.get(cacheKey);
        auditLog.push({ requestId, tenantId, workspaceId, alias, outcome: 'CACHE_HIT' });
        return sendJson(res, 200, hit, {
          'X-Quant-Request-Id': requestId,
          'X-Quant-Model-Alias': alias,
          'X-Quant-Cache': 'HIT',
        });
      }

      const resolvedSecret = virtualKeySecrets[route.virtualKeyId];
      if (!resolvedSecret) {
        return sendJson(
          res,
          503,
          {
            error: {
              code: 'UPSTREAM_UNAVAILABLE',
              message: 'Upstream model provider is temporarily unavailable.',
              retryable: true,
              request_id: requestId,
            },
          },
          { 'X-Quant-Request-Id': requestId, 'X-Quant-Model-Alias': alias },
        );
      }

      try {
        const upstream = await upstreamHandler({
          alias,
          route,
          providerKey: resolvedSecret,
          tenantId,
          workspaceId,
          body,
        });

        spendByTenant.set(tenantId, spent + estimatedCostUsd);
        auditLog.push({
          requestId,
          tenantId,
          workspaceId,
          alias,
          virtualKeyId: route.virtualKeyId,
          outcome: 'OK',
          stream: Boolean(body.stream),
        });

        if (body.stream) {
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-store',
            'X-Quant-Request-Id': requestId,
            'X-Quant-Model-Alias': alias,
          });
          for (const chunk of upstream.chunks) {
            res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          }
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (cacheEnabled) {
          cache.set(cacheKey, upstream.body);
        }
        return sendJson(res, 200, upstream.body, {
          'X-Quant-Request-Id': requestId,
          'X-Quant-Model-Alias': alias,
          'X-Quant-Cache': 'MISS',
        });
      } catch {
        // Never echo upstream error body or keys to clients.
        auditLog.push({ requestId, tenantId, workspaceId, alias, outcome: 'UPSTREAM_UNAVAILABLE' });
        return sendJson(
          res,
          503,
          {
            error: {
              code: 'UPSTREAM_UNAVAILABLE',
              message: 'Upstream model provider is temporarily unavailable.',
              retryable: true,
              request_id: requestId,
            },
          },
          { 'X-Quant-Request-Id': requestId, 'X-Quant-Model-Alias': alias },
        );
      }
    }

    return sendJson(
      res,
      404,
      { error: { code: 'INVALID_REQUEST', message: 'Route not found.', retryable: false, request_id: requestId } },
      { 'X-Quant-Request-Id': requestId },
    );
  });

  return {
    server,
    auditLog,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          resolve({ url: `http://127.0.0.1:${addr.port}`, port: addr.port });
        });
      }),
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
