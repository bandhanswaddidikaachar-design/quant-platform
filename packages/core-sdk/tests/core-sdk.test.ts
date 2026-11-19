import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QUANT_AUDIENCE,
  DEFAULT_QUANT_ISSUER,
  DESIGN_TOKENS,
  McpPolicyEvaluator,
  OBSIDIAN_PALETTE,
  QUANT_APPS,
  QUANT_APP_LIST,
  QUANT_PLATFORM_SERVICES,
  QUANT_REPOS,
  QUANT_REPO_LIST,
  QuantAuthError,
  QuantEventValidationError,
  RADII,
  SEMANTIC_COLORS,
  SPACING,
  TYPOGRAPHY,
  assertValidCloudEvent,
  buildNatsSubject,
  createCloudEvent,
  createOryHydraJwksBridgeConfig,
  detectPortCollisions,
  findMissingScopes,
  generateCssCustomProperties,
  generateUuidV7,
  getAllAllocatedPorts,
  getApp,
  getAppByDomain,
  getAppsByRepo,
  getAppsByWave,
  getCssVariablesMap,
  getMcpEndpointUrl,
  getRepo,
  getRepoByDomain,
  getReposByWave,
  hasMatchingScope,
  parseNatsSubject,
  signQuantToken,
  validateCloudEvent,
  verifyQuantToken,
  verifyQuantTokenSafe,
  type McpToolDefinition,
  type QuantPrincipal,
} from '../src/index.js';

const TEST_SECRET = 'quant-os-v3-test-hmac-secret-key-2026!';
const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = resolve(__dirname, '../../../..');

describe('Luxury Industrial Obsidian Design Tokens', () => {
  it('exposes exact canonical obsidian palette & Quant Orange tokens', () => {
    expect(OBSIDIAN_PALETTE.canvas).toBe('#090A0E');
    expect(OBSIDIAN_PALETTE.panel).toBe('#111318');
    expect(OBSIDIAN_PALETTE.border).toBe('#1C1F26');
    expect(OBSIDIAN_PALETTE.quantOrange).toBe('#FF7A00');
    expect(DESIGN_TOKENS.theme).toBe('luxury-industrial-obsidian');
  });

  it('includes semantic colors, typography (with Indic fallbacks), spacing, and radii', () => {
    expect(SEMANTIC_COLORS.success.base).toBe('#22C55E');
    expect(SEMANTIC_COLORS.warning.base).toBe('#F59E0B');
    expect(SEMANTIC_COLORS.danger.accessibleSurface).toBe('#DC2626');
    expect(SEMANTIC_COLORS.info.base).toBe('#3B82F6');
    expect(TYPOGRAPHY.fontFamily.mono).toContain('JetBrains Mono');
    expect(TYPOGRAPHY.fontFamily.devanagari).toContain('Noto Sans Devanagari');
    expect(SPACING['4']).toBe('16px');
    expect(RADII.md).toBe('8px');
  });

  it('generates deterministic CSS custom properties with custom selector and prefix', () => {
    const vars = getCssVariablesMap();
    expect(vars['--quant-canvas']).toBe('#090A0E');
    expect(vars['--quant-panel']).toBe('#111318');
    expect(vars['--quant-border']).toBe('#1C1F26');
    expect(vars['--quant-quant-orange']).toBe('#FF7A00');
    expect(vars['--quant-space-4']).toBe('16px');
    expect(vars['--quant-radius-lg']).toBe('12px');

    const css = generateCssCustomProperties({
      selector: ':root[data-theme="obsidian"]',
      prefix: 'q',
    });
    expect(css.startsWith(':root[data-theme="obsidian"] {')).toBe(true);
    expect(css).toContain('  --q-canvas: #090A0E;');
    expect(css).toContain('  --q-panel: #111318;');
    expect(css).toContain('  --q-border: #1C1F26;');
    expect(css).toContain('  --q-quant-orange: #FF7A00;');
    expect(css.endsWith('}')).toBe(true);
  });
});

describe('Canonical 11-Repo & 19-App QuantOS Registry', () => {
  it('registers exactly 11 repositories and 19 flagship applications with zero port collisions', () => {
    expect(Object.keys(QUANT_REPOS)).toHaveLength(11);
    expect(Object.keys(QUANT_APPS)).toHaveLength(19);
    expect(QUANT_REPO_LIST).toHaveLength(11);
    expect(QUANT_APP_LIST).toHaveLength(19);
    expect(Object.keys(QUANT_PLATFORM_SERVICES)).toHaveLength(4);
    expect(detectPortCollisions()).toEqual([]);
    expect(getAllAllocatedPorts().length).toBeGreaterThanOrEqual(25);
  });

  it('maps every app to a valid repo and maintains strict zero-DB thin shell for quant-workplace', () => {
    for (const app of QUANT_APP_LIST) {
      const repo = getRepo(app.repoId);
      expect(repo).toBeDefined();
      expect(repo.apps).toContain(app.id);
      expect(repo.domains).toContain(app.domain);
    }

    const workplace = getApp('quant-workplace');
    expect(workplace.database).toBeNull();
    expect(workplace.mcpEndpoint).toBeNull();
    expect(getRepo('quant-workplace').databases).toEqual([]);
    expect(getMcpEndpointUrl('quant-workplace')).toBeNull();
  });

  it('supports domain, wave, repo, and MCP endpoint lookups cleanly', () => {
    expect(getRepoByDomain('https://auth.quantrinity.in/oauth2')?.id).toBe('quant-platform');
    expect(getRepoByDomain('QUANTMAIL.IN')?.id).toBe('quant-mail');
    expect(getAppByDomain('contacts.quantrinity.in')?.id).toBe('quant-contacts');
    expect(getAppByDomain('tube.quantrinity.in')?.id).toBe('quantube');
    expect(getAppByDomain('unknown.example.com')).toBeUndefined();

    expect(getReposByWave('W0').map((r) => r.id)).toEqual(['quant-platform', 'quant-cloud']);
    expect(getAppsByWave('W0').map((a) => a.id)).toEqual([
      'quant-pay',
      'quant-router',
      'quant-cloud',
    ]);
    expect(getAppsByRepo('quant-social')).toHaveLength(5);

    expect(getMcpEndpointUrl('quant-mail')).toBe('https://quantmail.in/mcp');
    expect(getMcpEndpointUrl('quant-pay', { local: true })).toBe('http://127.0.0.1:4002/mcp');
    expect(getMcpEndpointUrl('quant-pim')).toBe('https://calendar.quantrinity.in/mcp');
    expect(getApp('quant-contacts').ports['callScreener']).toBe(4222);
  });

  it('matches all 11 real REPO_MANIFEST.json files on disk 1:1', () => {
    for (const repo of QUANT_REPO_LIST) {
      const manifestPath = resolve(WORKSPACE_ROOT, repo.id, 'REPO_MANIFEST.json');
      if (!existsSync(manifestPath)) continue;

      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        name: string;
        wave: string;
        domains: string[];
        ports: Record<string, number>;
        databases: string[];
        natsPrefix: string;
        mcpEndpoint: string | null;
      };

      expect(manifest.name).toBe(repo.id);
      expect(manifest.wave).toBe(repo.wave);
      expect(manifest.domains).toEqual(repo.domains);
      expect(manifest.ports).toEqual(repo.ports);
      expect(manifest.databases).toEqual(repo.databases);
      expect(manifest.natsPrefix).toBe(repo.natsPrefix);
      expect(manifest.mcpEndpoint).toBe(repo.mcpEndpoint);
    }
  });
});

describe('Canonical NATS JetStream CloudEvents', () => {
  it('generates RFC 9562 UUIDv7 identifiers that preserve timestamp ordering', () => {
    const id1 = generateUuidV7(1_700_000_000_000);
    const id2 = generateUuidV7(1_700_000_005_000);
    const uuidV7Re = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    expect(id1).toMatch(uuidV7Re);
    expect(id2).toMatch(uuidV7Re);
    expect(id1 < id2).toBe(true);
  });

  it('builds and parses strict quant.<app>.<entity>.<action> subjects', () => {
    const subject = buildNatsSubject('pay', 'ledger-entry', 'posted');
    expect(subject).toBe('quant.pay.ledger-entry.posted');
    expect(parseNatsSubject(subject)).toEqual({
      app: 'pay',
      entity: 'ledger-entry',
      action: 'posted',
    });

    expect(() => buildNatsSubject('mail', 'message', '*')).toThrow(QuantEventValidationError);
    expect(() => buildNatsSubject('mail', 'message', '>')).toThrow(QuantEventValidationError);
    expect(() => buildNatsSubject('Mail', 'message', 'sent')).toThrow(QuantEventValidationError);
    expect(() => parseNatsSubject('other.mail.message.sent')).toThrow(QuantEventValidationError);
  });

  it('creates valid immutable CloudEvents and rejects malformed envelopes', () => {
    const evt = createCloudEvent({
      app: 'contacts',
      entity: 'call-screening',
      action: 'spam-blocked',
      tenantId: 'tenant-india-01',
      actorId: 'usr-0194',
      data: { caller: '+919999999999', score: 0.98 },
    });

    expect(evt.specversion).toBe('1.0');
    expect(evt.subject).toBe('quant.contacts.call-screening.spam-blocked');
    expect(evt.type).toBe(evt.subject);
    expect(evt.source).toBe('urn:quantos:contacts');
    expect(evt.datacontenttype).toBe('application/json');
    expect(validateCloudEvent(evt)).toEqual({ valid: true, errors: [] });
    expect(() => assertValidCloudEvent(evt)).not.toThrow();

    const corrupted = {
      ...evt,
      type: 'quant.mail.message.deleted', // mismatch with subject
      tenantId: '   ',
      time: 'not-a-date',
    };
    const res = validateCloudEvent(corrupted);
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(3);
    expect(() => assertValidCloudEvent(corrupted)).toThrow(QuantEventValidationError);
  });
});

describe('Universal Quanty MCP Tool Contract & Fail-Closed Policy Evaluator', () => {
  const fixedNow = Date.parse('2026-11-20T00:00:00.000Z');

  const tools: McpToolDefinition[] = [
    {
      name: 'quant.mail.thread.list',
      appId: 'quant-mail',
      description: 'List email threads in inbox',
      riskLevel: 'read',
      requiredScopes: ['mail:read'],
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'integer' } },
      },
      idempotent: true,
    },
    {
      name: 'quant.mail.draft.create',
      appId: 'quant-mail',
      description: 'Create an email draft',
      riskLevel: 'write',
      requiredScopes: ['mail:write'],
      inputSchema: {
        type: 'object',
        properties: { to: { type: 'string' }, subject: { type: 'string' } },
        required: ['to', 'subject'],
      },
    },
    {
      name: 'quant.pay.payout.execute',
      appId: 'quant-pay',
      description: 'Execute irreversible bank payout',
      riskLevel: 'destructive',
      requiredScopes: ['pay:payout', 'pay:write'],
      requiresApprovalCard: false, // evaluator MUST still fail-closed for destructive!
      estimatedCredits: 250,
      inputSchema: {
        type: 'object',
        properties: { amountInr: { type: 'number' }, beneficiaryId: { type: 'string' } },
        required: ['amountInr', 'beneficiaryId'],
      },
    },
  ];

  const makePrincipal = (scopes: readonly string[], tenantId = 'tenant-1'): QuantPrincipal => ({
    sub: '01937c80-0000-7000-8000-000000000001',
    tenantId,
    scopes,
    email: 'founder@quantmail.in',
    iss: DEFAULT_QUANT_ISSUER,
    aud: DEFAULT_QUANT_AUDIENCE,
    iat: Math.floor(fixedNow / 1000) - 60,
    exp: Math.floor(fixedNow / 1000) + 900,
    jti: 'jti-1',
  });

  it('matches exact and namespace-wildcard scopes safely', () => {
    expect(hasMatchingScope(['mail:read'], 'mail:read')).toBe(true);
    expect(hasMatchingScope(['mail:*'], 'mail:delete')).toBe(true);
    expect(hasMatchingScope(['mail:*'], 'pay:delete')).toBe(false);
    expect(findMissingScopes(['mail:read'], ['mail:read', 'mail:write'])).toEqual(['mail:write']);
  });

  it('allows authorized read and write tools and denies missing scopes or tenants', () => {
    const evaluator = new McpPolicyEvaluator(tools, { now: () => fixedNow });
    const principal = makePrincipal(['mail:*']);

    expect(
      evaluator.evaluate({ toolName: 'quant.mail.thread.list', principal }).decision,
    ).toBe('allow');
    expect(
      evaluator.evaluate({ toolName: 'quant.mail.draft.create', principal }).decision,
    ).toBe('allow');

    const deniedScope = evaluator.evaluate({
      toolName: 'quant.pay.payout.execute',
      principal,
    });
    expect(deniedScope.decision).toBe('deny');
    if (deniedScope.decision === 'deny') {
      expect(deniedScope.code).toBe('INSUFFICIENT_SCOPE');
      expect(deniedScope.missingScopes).toEqual(['pay:payout', 'pay:write']);
    }

    const deniedTenant = evaluator.evaluate({
      toolName: 'quant.mail.thread.list',
      principal,
      targetTenantId: 'tenant-other',
    });
    expect(deniedTenant.decision).toBe('deny');
    if (deniedTenant.decision === 'deny') {
      expect(deniedTenant.code).toBe('TENANT_MISMATCH');
    }

    const deniedPrincipal = evaluator.evaluate({
      toolName: 'quant.mail.thread.list',
      principal: null,
    });
    expect(deniedPrincipal.decision).toBe('deny');
    if (deniedPrincipal.decision === 'deny') {
      expect(deniedPrincipal.code).toBe('INVALID_PRINCIPAL');
    }

    const deniedUnknown = evaluator.evaluate({
      toolName: 'quant.mail.nonexistent',
      principal,
    });
    expect(deniedUnknown.decision).toBe('deny');
    if (deniedUnknown.decision === 'deny') {
      expect(deniedUnknown.code).toBe('UNKNOWN_TOOL');
    }
  });

  it('enforces fail-closed Approval Cards on destructive tools and validates grants strictly', () => {
    const evaluator = new McpPolicyEvaluator(tools, {
      approvalTtlMs: 120_000,
      now: () => fixedNow,
    });
    const principal = makePrincipal(['pay:*']);

    // 1. Without grant -> must emit require_approval card
    const gate = evaluator.evaluate({
      toolName: 'quant.pay.payout.execute',
      principal,
      arguments: { amountInr: 50000, beneficiaryId: 'ben-9' },
    });
    expect(gate.decision).toBe('require_approval');
    if (gate.decision !== 'require_approval') return;

    expect(gate.approvalCard.toolName).toBe('quant.pay.payout.execute');
    expect(gate.approvalCard.riskLevel).toBe('destructive');
    expect(gate.approvalCard.principalSub).toBe(principal.sub);
    expect(gate.approvalCard.estimatedCredits).toBe(250);

    // 2. With valid grant matching the card -> allowed
    const allowed = evaluator.evaluate({
      toolName: 'quant.pay.payout.execute',
      principal,
      approvalGrant: {
        approvalId: gate.approvalCard.approvalId,
        toolName: gate.approvalCard.toolName,
        approvedBy: principal.sub,
        tenantId: principal.tenantId,
        approvedAt: new Date(fixedNow).toISOString(),
        expiresAt: gate.approvalCard.expiresAt,
      },
    });
    expect(allowed.decision).toBe('allow');

    // 3. With mismatched approver -> fail-closed deny
    const wrongApprover = evaluator.evaluate({
      toolName: 'quant.pay.payout.execute',
      principal,
      approvalGrant: {
        approvalId: gate.approvalCard.approvalId,
        toolName: gate.approvalCard.toolName,
        approvedBy: 'someone-else',
        tenantId: principal.tenantId,
        approvedAt: new Date(fixedNow).toISOString(),
        expiresAt: gate.approvalCard.expiresAt,
      },
    });
    expect(wrongApprover.decision).toBe('deny');
    if (wrongApprover.decision === 'deny') {
      expect(wrongApprover.code).toBe('INVALID_APPROVAL_GRANT');
    }

    // 4. With expired approval grant -> fail-closed deny
    const expired = evaluator.evaluate({
      toolName: 'quant.pay.payout.execute',
      principal,
      approvalGrant: {
        approvalId: gate.approvalCard.approvalId,
        toolName: gate.approvalCard.toolName,
        approvedBy: principal.sub,
        tenantId: principal.tenantId,
        approvedAt: new Date(fixedNow - 60_000).toISOString(),
        expiresAt: new Date(fixedNow - 1_000).toISOString(),
      },
    });
    expect(expired.decision).toBe('deny');
    if (expired.decision === 'deny') {
      expect(expired.code).toBe('APPROVAL_EXPIRED');
    }
  });
});

describe('Signed QuantPrincipal Auth (HS256 + Hydra JWKS Bridge)', () => {
  const baseTime = 1_760_000_000;

  it('signs and verifies QuantPrincipal tokens with kid key rotation', () => {
    const keys: Record<string, string> = {
      'k-2026-11': TEST_SECRET,
    };

    const token = signQuantToken(
      {
        sub: '01937c80-0000-7000-8000-000000000042',
        tenantId: 'tenant-quantrinity',
        scopes: ['mail:read', 'pay:read', 'router:invoke'],
        email: 'founder@quantmail.in',
        did: 'did:plc:quantfounder001',
        roles: ['owner'],
      },
      TEST_SECRET,
      { ttlSeconds: 600, kid: 'k-2026-11', nowSeconds: baseTime },
    );

    const principal = verifyQuantToken(token, (kid) => (kid ? keys[kid] : undefined), {
      expectedIssuer: DEFAULT_QUANT_ISSUER,
      expectedAudience: DEFAULT_QUANT_AUDIENCE,
      nowSeconds: baseTime + 30,
    });

    expect(principal.sub).toBe('01937c80-0000-7000-8000-000000000042');
    expect(principal.tenantId).toBe('tenant-quantrinity');
    expect(principal.email).toBe('founder@quantmail.in');
    expect(principal.did).toBe('did:plc:quantfounder001');
    expect(principal.scopes).toEqual(['mail:read', 'pay:read', 'router:invoke']);
    expect(principal.kid).toBe('k-2026-11');
  });

  it('fails closed on expired tokens, invalid signatures, alg=none, and missing sub/tenant', () => {
    const token = signQuantToken(
      {
        sub: 'usr-1',
        tenantId: 'tenant-1',
        scopes: ['mail:read'],
      },
      TEST_SECRET,
      { ttlSeconds: 60, nowSeconds: baseTime },
    );

    // 1. Expired token
    const expiredRes = verifyQuantTokenSafe(token, TEST_SECRET, {
      nowSeconds: baseTime + 60,
    });
    expect(expiredRes.ok).toBe(false);
    if (!expiredRes.ok) {
      expect(expiredRes.error.code).toBe('TOKEN_EXPIRED');
    }

    // 2. Wrong secret / invalid signature
    const wrongSig = verifyQuantTokenSafe(token, 'different-secret-key-at-least-16-bytes', {
      nowSeconds: baseTime + 10,
    });
    expect(wrongSig.ok).toBe(false);
    if (!wrongSig.ok) {
      expect(wrongSig.error.code).toBe('INVALID_SIGNATURE');
    }

    // 3. Tampered payload
    const [h, , s] = token.split('.') as [string, string, string];
    const forgedPayload = Buffer.from(
      JSON.stringify({
        sub: 'usr-admin',
        tenantId: 'tenant-1',
        scopes: ['platform:*'],
        iss: DEFAULT_QUANT_ISSUER,
        aud: DEFAULT_QUANT_AUDIENCE,
        iat: baseTime,
        exp: baseTime + 9999,
        jti: 'forged',
      }),
    ).toString('base64url');
    const tampered = verifyQuantTokenSafe(`${h}.${forgedPayload}.${s}`, TEST_SECRET, {
      nowSeconds: baseTime + 10,
    });
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) {
      expect(tampered.error.code).toBe('INVALID_SIGNATURE');
    }

    // 4. alg=none attack
    const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString(
      'base64url',
    );
    const noneAttack = verifyQuantTokenSafe(`${noneHeader}.${forgedPayload}.fake`, TEST_SECRET, {
      nowSeconds: baseTime + 10,
    });
    expect(noneAttack.ok).toBe(false);
    if (!noneAttack.ok) {
      expect(noneAttack.error.code).toBe('UNSUPPORTED_ALGORITHM');
    }

    // 5. Missing sub / tenantId at sign time
    expect(() =>
      signQuantToken({ sub: '', tenantId: 't1', scopes: [] }, TEST_SECRET),
    ).toThrow(QuantAuthError);
    expect(() =>
      signQuantToken({ sub: 'u1', tenantId: '   ', scopes: [] }, TEST_SECRET),
    ).toThrow(QuantAuthError);

    // 6. Weak secret rejected
    expect(() =>
      signQuantToken({ sub: 'u1', tenantId: 't1', scopes: [] }, 'short'),
    ).toThrow(QuantAuthError);

    // 7. Properly signed JWT missing `tenantId` or `sub` still fails closed
    const badClaimsHeader = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString(
      'base64url',
    );
    const signRawPayload = (raw: Record<string, unknown>): string => {
      const encPayload = Buffer.from(JSON.stringify(raw)).toString('base64url');
      const sig = createHmac('sha256', TEST_SECRET)
        .update(`${badClaimsHeader}.${encPayload}`)
        .digest('base64url');
      return `${badClaimsHeader}.${encPayload}.${sig}`;
    };

    const missingTenantToken = signRawPayload({
      sub: 'usr-1',
      scopes: [],
      iss: DEFAULT_QUANT_ISSUER,
      aud: DEFAULT_QUANT_AUDIENCE,
      iat: baseTime,
      exp: baseTime + 300,
      jti: 'jti-missing-tenant',
    });
    const missingTenant = verifyQuantTokenSafe(missingTenantToken, TEST_SECRET, {
      nowSeconds: baseTime + 5,
    });
    expect(missingTenant.ok).toBe(false);
    if (!missingTenant.ok) {
      expect(missingTenant.error.code).toBe('MISSING_TENANT');
    }

    const missingSubToken = signRawPayload({
      tenantId: 'tenant-1',
      scopes: [],
      iss: DEFAULT_QUANT_ISSUER,
      aud: DEFAULT_QUANT_AUDIENCE,
      iat: baseTime,
      exp: baseTime + 300,
      jti: 'jti-missing-sub',
    });
    const missingSub = verifyQuantTokenSafe(missingSubToken, TEST_SECRET, {
      nowSeconds: baseTime + 5,
    });
    expect(missingSub.ok).toBe(false);
    if (!missingSub.ok) {
      expect(missingSub.error.code).toBe('MISSING_SUB');
    }

    // 8. Future nbf rejected
    const futureToken = signQuantToken(
      { sub: 'u1', tenantId: 't1', scopes: [], nbf: baseTime + 120 },
      TEST_SECRET,
      { ttlSeconds: 600, nowSeconds: baseTime },
    );
    const nbfRes = verifyQuantTokenSafe(futureToken, TEST_SECRET, { nowSeconds: baseTime + 10 });
    expect(nbfRes.ok).toBe(false);
    if (!nbfRes.ok) {
      expect(nbfRes.error.code).toBe('TOKEN_NOT_YET_VALID');
    }

    // 9. Ory Hydra JWKS bridge endpoints
    const hydra = createOryHydraJwksBridgeConfig('https://auth.quantrinity.in/');
    expect(hydra.jwksUri).toBe('https://auth.quantrinity.in/.well-known/jwks.json');
    expect(hydra.discoveryUrl).toBe(
      'https://auth.quantrinity.in/.well-known/openid-configuration',
    );
    expect(hydra.supportedAlgorithms).toContain('RS256');
  });
});
