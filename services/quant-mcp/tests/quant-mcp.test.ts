import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  McpError,
  QuantIdTokenVault,
  ReplayMcpTransport,
  assertDestinationAllowed,
  computeApprovalDigest,
  createMcpGateway,
  createQuantMcpServer,
  parseConnectorFixture,
  redactAuditRecord,
  signPrincipalToken,
  signToolApproval,
  type ConnectorFixtureFile,
  type McpToolGateway,
  type McpTransport,
  type McpTransportRequest,
  type QuantPrincipal,
  type ToolApprovalGrant,
} from '../src/index.js';

const SIGNING_KEY = 'quant-mcp-test-signing-key-0123456789abcdef';
const CONNECTOR_SECRET = 'connector-secret-SENTINEL-mail-9f2a41';
const DRIVE_SECRET = 'connector-secret-SENTINEL-drive-77bc12';
const LOCAL_SECRET = 'connector-secret-SENTINEL-local-5d0e93';

const FIXED_NOW_MS = 1_767_000_000_000;
const NOW_SECONDS = Math.floor(FIXED_NOW_MS / 1000);

function now(): number {
  return FIXED_NOW_MS;
}

const fixtureUrl = new URL('../fixtures/connectors.json', import.meta.url);

function loadFixture(): ConnectorFixtureFile {
  return parseConnectorFixture(JSON.parse(readFileSync(fixtureUrl, 'utf8')) as unknown);
}

function makePrincipal(overrides: Partial<QuantPrincipal> = {}): QuantPrincipal {
  return {
    sub: 'user-alice',
    tenantId: 'tenant-acme',
    scopes: ['mail:read', 'mail:write', 'drive:read', 'local:read'],
    iss: 'https://id.quantmail.in/oidc',
    aud: 'quant-os',
    iat: NOW_SECONDS,
    exp: NOW_SECONDS + 900,
    jti: 'principal-jti-alice-acme',
    ...overrides,
  };
}

interface Harness {
  readonly gateway: McpToolGateway;
  readonly vault: QuantIdTokenVault;
  readonly fixture: ConnectorFixtureFile;
}

function makeHarness(
  options: { readonly transport?: McpTransport; readonly registerCredentials?: boolean } = {},
): Harness {
  const fixture = loadFixture();
  const vault = new QuantIdTokenVault({ signingKey: SIGNING_KEY, now });
  if (options.registerCredentials !== false) {
    vault.registerConnectorCredential('quant-mail', 'tenant-acme', CONNECTOR_SECRET);
    vault.registerConnectorCredential('quant-drive', 'tenant-acme', DRIVE_SECRET);
    vault.registerConnectorCredential('quant-local-fixture', 'tenant-acme', LOCAL_SECRET);
  }
  const gateway = createMcpGateway({
    vault,
    fixture,
    now,
    transport: options.transport ?? new ReplayMcpTransport(fixture),
  });
  return { gateway, vault, fixture };
}

function makeApproval(input: {
  readonly serverId: string;
  readonly toolName: string;
  readonly tenantId: string;
  readonly sub: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly digestOverride?: string;
  readonly expiresAt?: string;
  readonly approvalId?: string;
  readonly signatureOverride?: string;
}): ToolApprovalGrant {
  const signed = signToolApproval(
    {
      approvalId: input.approvalId ?? `appr_fixture_${Math.random().toString(16).slice(2, 10)}`,
      toolName: input.toolName,
      serverId: input.serverId,
      sub: input.sub,
      tenantId: input.tenantId,
      argumentsDigest:
        input.digestOverride ??
        computeApprovalDigest({
          serverId: input.serverId,
          toolName: input.toolName,
          tenantId: input.tenantId,
          sub: input.sub,
          arguments: input.args,
        }),
      approvedBy: input.sub,
      approvedAt: new Date(FIXED_NOW_MS).toISOString(),
      expiresAt: input.expiresAt ?? new Date(FIXED_NOW_MS + 60_000).toISOString(),
    },
    SIGNING_KEY,
  );
  return input.signatureOverride !== undefined ? { ...signed, signature: input.signatureOverride } : signed;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('quant-mcp — scoped read-only invocation via offline replay', () => {
  it('invokes a read tool through the replay fixture and emits a redacted audit event', async () => {
    const { gateway } = makeHarness();

    const result = await gateway.invoke({
      serverId: 'quant-mail',
      toolName: 'quant.mail.messages.list',
      principal: makePrincipal(),
      arguments: { folder: 'inbox' },
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.riskLevel).toBe('read');
    expect(result.result).toMatchObject({ folder: 'inbox', count: 2 });

    const audit = result.auditEvent;
    expect(audit.decision).toBe('allow');
    expect(audit.type).toBe('mcp.tool.invocation');
    expect(audit.serverId).toBe('quant-mail');
    expect(audit.toolName).toBe('quant.mail.messages.list');
    expect(audit.tenantId).toBe('tenant-acme');
    expect(audit.argumentsDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(audit.targetHost).toBe('mail.quantrinity.in');
    // No raw arguments and no credential material in the audit record.
    expect(JSON.stringify(audit)).not.toContain('inbox');
    expect(JSON.stringify(audit)).not.toMatch(/bearer\s/i);
    expect(gateway.getAuditEvents()).toHaveLength(1);
  });

  it('serves only public descriptors from GET /mcp (no credentials, no replay bodies)', async () => {
    const { gateway } = makeHarness();
    const servers = gateway.listServers();
    expect(servers.map((s) => s.serverId)).toEqual([
      'quant-drive',
      'quant-local-fixture',
      'quant-mail',
    ]);
    const serialized = JSON.stringify(servers);
    expect(serialized).not.toContain('replay');
    expect(serialized).not.toMatch(/connector-secret/i);
    expect(serialized).not.toMatch(/authorization/i);
  });
});

describe('quant-mcp — scope and tenant isolation', () => {
  it('denies an unscoped / wrong-scope call with 403 INSUFFICIENT_SCOPE', async () => {
    const { gateway } = makeHarness();

    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.mail.messages.list',
        principal: makePrincipal({ scopes: ['drive:read'] }),
        arguments: { folder: 'inbox' },
      }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_SCOPE', statusCode: 403 });

    const outcome = await gateway.invokeSafe({
      serverId: 'quant-mail',
      toolName: 'quant.mail.messages.list',
      principal: makePrincipal({ scopes: [] }),
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('INSUFFICIENT_SCOPE');
      expect(outcome.error.statusCode).toBe(403);
      expect(outcome.auditEvent.decision).toBe('deny');
    }
  });

  it('denies a cross-tenant call with 403 TENANT_MISMATCH', async () => {
    const { gateway } = makeHarness();

    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.mail.messages.list',
        principal: makePrincipal(),
        targetTenantId: 'tenant-globex',
        arguments: { folder: 'inbox' },
      }),
    ).rejects.toMatchObject({ code: 'TENANT_MISMATCH', statusCode: 403 });

    const denied = await gateway.invokeSafe({
      serverId: 'quant-mail',
      toolName: 'quant.mail.messages.list',
      principal: makePrincipal(),
      targetTenantId: 'tenant-globex',
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe('TENANT_MISMATCH');
  });

  it('denies an expired / invalid QuantID principal with INVALID_PRINCIPAL', async () => {
    const { gateway } = makeHarness();

    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.mail.messages.list',
        principal: makePrincipal({ exp: NOW_SECONDS - 1 }),
        arguments: { folder: 'inbox' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PRINCIPAL' });

    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.not.a.real.tool',
        principal: makePrincipal(),
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_TOOL' });
  });
});

describe('quant-mcp — SSRF & destination guard (transport never invoked)', () => {
  it('blocks metadata, private, loopback, and unallowlisted targets before transport', async () => {
    const calls: McpTransportRequest[] = [];
    const spyTransport: McpTransport = {
      kind: 'replay',
      async send(request) {
        calls.push(request);
        return { status: 200, body: { ok: true } };
      },
    };
    const { gateway } = makeHarness({ transport: spyTransport });

    const attempts: ReadonlyArray<readonly [string, string]> = [
      ['http://169.254.169.254/latest/meta-data/', 'SSRF_BLOCKED'],
      ['http://10.0.0.5/', 'SSRF_BLOCKED'],
      ['http://192.168.1.10/', 'SSRF_BLOCKED'],
      ['http://172.16.4.9/', 'SSRF_BLOCKED'],
      ['http://127.0.0.1:4010/mcp', 'SSRF_BLOCKED'],
      ['https://evil.example/steal', 'DESTINATION_NOT_ALLOWED'],
      ['http://mail.quantrinity.in/mcp', 'DESTINATION_NOT_ALLOWED'],
    ];

    for (const [targetUrl, code] of attempts) {
      await expect(
        gateway.invoke({
          serverId: 'quant-mail',
          toolName: 'quant.mail.messages.list',
          principal: makePrincipal(),
          targetUrl,
          arguments: { folder: 'inbox' },
        }),
      ).rejects.toMatchObject({ code });
    }

    expect(calls).toHaveLength(0);
    const denials = gateway.getAuditEvents().filter((event) => event.decision === 'deny');
    expect(denials).toHaveLength(attempts.length);
  });

  it('allows the explicitly opted-in loopback fixture only on the exact port + path', async () => {
    const calls: McpTransportRequest[] = [];
    const spyTransport: McpTransport = {
      kind: 'replay',
      async send(request) {
        calls.push(request);
        return { status: 200, body: { ok: true } };
      },
    };
    const { gateway } = makeHarness({ transport: spyTransport });

    await expect(
      gateway.invoke({
        serverId: 'quant-local-fixture',
        toolName: 'quant.local.echo',
        principal: makePrincipal(),
        targetUrl: 'http://127.0.0.1:4010/mcp/invoke',
        arguments: { value: 'hello' },
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(calls).toHaveLength(1);

    // Wrong port must still fail closed.
    await expect(
      gateway.invoke({
        serverId: 'quant-local-fixture',
        toolName: 'quant.local.echo',
        principal: makePrincipal(),
        targetUrl: 'http://127.0.0.1:9999/mcp/invoke',
        arguments: { value: 'hello' },
      }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

    // Wrong path must still fail closed.
    await expect(
      gateway.invoke({
        serverId: 'quant-local-fixture',
        toolName: 'quant.local.echo',
        principal: makePrincipal(),
        targetUrl: 'http://127.0.0.1:4010/admin',
        arguments: { value: 'hello' },
      }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

    expect(calls).toHaveLength(1);
  });

  it('exposes assertDestinationAllowed with typed errors and no credential leakage', () => {
    const policy = {
      baseUrl: 'https://mail.quantrinity.in/mcp',
      destinationAllowlist: ['mail.quantrinity.in'],
    };
    expect(assertDestinationAllowed(policy, 'https://mail.quantrinity.in/mcp').hostname).toBe(
      'mail.quantrinity.in',
    );
    expect(() => assertDestinationAllowed(policy, 'http://user:pass@mail.quantrinity.in/mcp')).toThrow(
      McpError,
    );
    try {
      assertDestinationAllowed(policy, 'http://169.254.169.254/latest/meta-data/');
    } catch (err) {
      expect(err).toBeInstanceOf(McpError);
      expect((err as McpError).code).toBe('SSRF_BLOCKED');
      expect((err as McpError).message).not.toContain('pass');
    }
  });
});

describe('quant-mcp — credential secrecy', () => {
  it('never leaks the connector secret or QuantID token in audit, HTTP responses, or logs', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map((arg) => String(arg)).join(' '));
    });
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args.map((arg) => String(arg)).join(' '));
    });
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      logs.push(args.map((arg) => String(arg)).join(' '));
    });

    const { gateway, vault } = makeHarness();
    expect(vault.hasConnectorCredential('quant-mail', 'tenant-acme')).toBe(true);
    expect(JSON.stringify(vault.credentialSummary('quant-mail', 'tenant-acme'))).not.toContain(
      CONNECTOR_SECRET,
    );

    const token = signPrincipalToken(
      {
        sub: 'user-alice',
        tenantId: 'tenant-acme',
        scopes: ['mail:read'],
        jti: 'principal-jti-alice-acme',
      },
      SIGNING_KEY,
      { nowSeconds: NOW_SECONDS },
    );

    const app = createQuantMcpServer({ gateway, vault });
    const { url } = await app.listen(0, '127.0.0.1');
    try {
      const health = await fetch(`${url}/health`);
      const healthText = await health.text();

      const mcp = await fetch(`${url}/mcp`);
      const mcpText = await mcp.text();

      const invoke = await fetch(`${url}/mcp/invoke`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          serverId: 'quant-mail',
          toolName: 'quant.mail.messages.list',
          arguments: { folder: 'inbox' },
        }),
      });
      expect(invoke.status).toBe(200);
      const invokeText = await invoke.text();

      for (const text of [healthText, mcpText, invokeText, logs.join('\n')]) {
        expect(text).not.toContain(CONNECTOR_SECRET);
        expect(text).not.toContain(DRIVE_SECRET);
        expect(text).not.toContain(LOCAL_SECRET);
        expect(text).not.toContain(token);
        expect(text).not.toMatch(/connector-secret-SENTINEL/i);
      }

      const auditText = JSON.stringify(gateway.getAuditEvents());
      expect(auditText).not.toContain(CONNECTOR_SECRET);
      expect(auditText).not.toContain(token);
    } finally {
      await app.close();
    }
  });

  it('rejects an unauthenticated /mcp/invoke with 401 and no token echo', async () => {
    const { gateway, vault } = makeHarness();
    const app = createQuantMcpServer({ gateway, vault });
    const { url } = await app.listen(0, '127.0.0.1');
    try {
      const res = await fetch(`${url}/mcp/invoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ serverId: 'quant-mail', toolName: 'quant.mail.messages.list' }),
      });
      expect(res.status).toBe(401);
      const text = await res.text();
      expect(text).toContain('INVALID_PRINCIPAL');
      // No JWT-shaped token is echoed back.
      expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]{5,}/);
    } finally {
      await app.close();
    }
  });

  it('redactAuditRecord strips nested secrets, bearer values, and URL tokens', () => {
    const redacted = redactAuditRecord({
      authorization: 'Bearer super-secret-token-value',
      token: 'abc123',
      nested: { secret: 'shh', apiKey: 'key-123', api_key: 'key-456' },
      headers: { cookie: 'session=1' },
      url: 'https://mail.quantrinity.in/mcp?access_token=leaked&folder=inbox',
      note: 'Bearer another-leaked-value',
      keep: 'visible',
    });

    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain('super-secret-token-value');
    expect(serialized).not.toContain('abc123');
    expect(serialized).not.toContain('shh');
    expect(serialized).not.toContain('key-123');
    expect(serialized).not.toContain('leaked');
    expect(serialized).not.toContain('another-leaked-value');
    expect((redacted as { keep: string }).keep).toBe('visible');
  });
});

describe('quant-mcp — approval-gated write/destructive tools', () => {
  const args = { to: 'bob@quantrinity.in', subject: 'Status', body: 'All green.' };

  it('fails closed with APPROVAL_REQUIRED when a write tool has no approval', async () => {
    const { gateway } = makeHarness();
    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.mail.message.send',
        principal: makePrincipal(),
        arguments: args,
      }),
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED', statusCode: 403 });
  });

  it('fails closed when the approval digest is not bound to the arguments', async () => {
    const { gateway } = makeHarness();
    const approval = makeApproval({
      serverId: 'quant-mail',
      toolName: 'quant.mail.message.send',
      tenantId: 'tenant-acme',
      sub: 'user-alice',
      args,
      digestOverride: 'f'.repeat(64),
    });

    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.mail.message.send',
        principal: makePrincipal(),
        arguments: args,
        approval,
      }),
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  });

  it('fails closed when the approval has expired', async () => {
    const { gateway } = makeHarness();
    const approval = makeApproval({
      serverId: 'quant-mail',
      toolName: 'quant.mail.message.send',
      tenantId: 'tenant-acme',
      sub: 'user-alice',
      args,
      expiresAt: new Date(FIXED_NOW_MS - 1_000).toISOString(),
    });

    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.mail.message.send',
        principal: makePrincipal(),
        arguments: args,
        approval,
      }),
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  });

  it('executes a write tool when a digest-bound approval matches', async () => {
    const { gateway } = makeHarness();
    const approval = makeApproval({
      serverId: 'quant-mail',
      toolName: 'quant.mail.message.send',
      tenantId: 'tenant-acme',
      sub: 'user-alice',
      args,
    });

    const result = await gateway.invoke({
      serverId: 'quant-mail',
      toolName: 'quant.mail.message.send',
      principal: makePrincipal(),
      arguments: args,
      approval,
    });
    expect(result.ok).toBe(true);
    expect(result.result).toMatchObject({ queued: true });
  });

  it('requires approval for destructive tools too', async () => {
    const { gateway } = makeHarness();
    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.mail.message.delete',
        principal: makePrincipal(),
        arguments: { id: 'msg_fixture_001' },
      }),
    ).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });

    const approval = makeApproval({
      serverId: 'quant-mail',
      toolName: 'quant.mail.message.delete',
      tenantId: 'tenant-acme',
      sub: 'user-alice',
      args: { id: 'msg_fixture_001' },
    });
    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.mail.message.delete',
        principal: makePrincipal(),
        arguments: { id: 'msg_fixture_001' },
        approval,
      }),
    ).resolves.toMatchObject({ ok: true });
  });
});

describe('quant-mcp — QuantID grant exchange & replay protection', () => {
  it('issues a <=300s single-tool grant and rejects a second use', async () => {
    const { gateway, vault } = makeHarness();
    const principal = makePrincipal();

    const grant = vault.exchange(principal, {
      toolName: 'quant.mail.messages.list',
      serverId: 'quant-mail',
    });
    expect(grant.scope).toBe('ai.tools.quant.mail.messages.list');
    expect(grant.audience).toBe('mcp:quant-mail');
    expect(grant.expiresAt - grant.issuedAt).toBeLessThanOrEqual(300);
    expect(grant.expiresAt).toBeGreaterThan(grant.issuedAt);

    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.mail.messages.list',
        principal,
        grantToken: grant.token,
        arguments: { folder: 'inbox' },
      }),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      gateway.invoke({
        serverId: 'quant-mail',
        toolName: 'quant.mail.messages.list',
        principal,
        grantToken: grant.token,
        arguments: { folder: 'inbox' },
      }),
    ).rejects.toMatchObject({ code: 'TOKEN_REPLAYED' });
  });

  it('verifies a signed QuantID principal token and rejects tampered / expired tokens', () => {
    const vault = new QuantIdTokenVault({ signingKey: SIGNING_KEY, now });
    const token = signPrincipalToken(
      {
        sub: 'user-alice',
        tenantId: 'tenant-acme',
        scopes: ['mail:read'],
        jti: 'jti-signed-1',
      },
      SIGNING_KEY,
      { nowSeconds: NOW_SECONDS },
    );
    const principal = vault.verify(token);
    expect(principal.sub).toBe('user-alice');
    expect(principal.tenantId).toBe('tenant-acme');

    const [header, payload, signature] = token.split('.');
    const tampered = `${header}.${payload}.${(signature ?? '').slice(0, -2)}AA`;
    expect(() => vault.verify(tampered)).toThrow(McpError);

    const expired = signPrincipalToken(
      { sub: 'user-alice', tenantId: 'tenant-acme', scopes: ['mail:read'], ttlSeconds: 1 },
      SIGNING_KEY,
      { nowSeconds: NOW_SECONDS - 10 },
    );
    expect(() => vault.verify(expired)).toThrow(McpError);
  });
});

describe('quant-mcp — connector registry validation', () => {
  it('rejects unsafe base URLs and duplicate connectors at registration time', () => {
    const { gateway } = makeHarness();

    expect(() =>
      gateway.registerServer({
        serverId: 'unsafe-http',
        baseUrl: 'http://evil.example/mcp',
        destinationAllowlist: ['evil.example'],
        tools: [],
      }),
    ).toThrow(McpError);

    expect(() =>
      gateway.registerServer({
        serverId: 'unsafe-metadata',
        baseUrl: 'https://169.254.169.254/mcp',
        destinationAllowlist: ['169.254.169.254'],
        tools: [],
      }),
    ).toThrow(McpError);

    expect(() =>
      gateway.registerServer({
        serverId: 'quant-mail',
        baseUrl: 'https://mail.quantrinity.in/mcp',
        destinationAllowlist: ['mail.quantrinity.in'],
        tools: [],
      }),
    ).toThrow(/already registered/i);
  });
});
