/**
 * QuantOS v3.0 — Universal Quanty MCP Tool Contract & Fail-Closed Policy Evaluator
 *
 * Every QuantOS product repo exposes `/mcp` with typed tools classified as:
 *   - `read`        (safe read-only query; scope-gated)
 *   - `write`       (state mutation; scope-gated, optionally approval-gated)
 *   - `destructive` (irreversible / financial / deletion action; ALWAYS fail-closed
 *                    with an explicit Approval Card & verified Approval Grant)
 */

import type { QuantPrincipal } from './auth.js';
import { generateUuidV7 } from './events.js';
import type { QuantAppId } from './registry.js';

export type McpRiskLevel = 'read' | 'write' | 'destructive';

export interface McpToolParameterSchema {
  readonly type: 'object';
  readonly properties: Readonly<
    Record<
      string,
      {
        readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
        readonly description?: string;
        readonly enum?: readonly (string | number)[];
      }
    >
  >;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface McpToolDefinition {
  /** Namespaced tool identifier, e.g. `quant.mail.message.delete` */
  readonly name: string;
  /** Owning QuantOS app or platform namespace */
  readonly appId: QuantAppId | 'quant-platform';
  /** Human-readable description shown to Quanty and in Approval Cards */
  readonly description: string;
  /** Risk classification enforcing policy controls */
  readonly riskLevel: McpRiskLevel;
  /** Scopes required on the calling QuantPrincipal */
  readonly requiredScopes: readonly string[];
  /** Strict JSON Schema describing tool arguments */
  readonly inputSchema: McpToolParameterSchema;
  /** Whether invoking the tool repeatedly with the same args is safe */
  readonly idempotent?: boolean;
  /** Force an Approval Card even for `write` tools (destructive ALWAYS requires one) */
  readonly requiresApprovalCard?: boolean;
  /** Optional Quant Credits cost estimate surfaced in the Approval Card */
  readonly estimatedCredits?: number;
}

export interface McpApprovalCard {
  readonly approvalId: string;
  readonly toolName: string;
  readonly appId: QuantAppId | 'quant-platform';
  readonly riskLevel: McpRiskLevel;
  readonly principalSub: string;
  readonly tenantId: string;
  readonly summary: string;
  readonly argumentsPreview: Readonly<Record<string, unknown>>;
  readonly estimatedCredits?: number;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface McpApprovalGrant {
  readonly approvalId: string;
  readonly toolName: string;
  readonly approvedBy: string;
  readonly tenantId: string;
  readonly approvedAt: string;
  readonly expiresAt: string;
}

export type McpDenyCode =
  | 'INVALID_PRINCIPAL'
  | 'UNKNOWN_TOOL'
  | 'TENANT_MISMATCH'
  | 'INSUFFICIENT_SCOPE'
  | 'INVALID_APPROVAL_GRANT'
  | 'APPROVAL_EXPIRED';

export type McpEvaluationDecision =
  | {
      readonly decision: 'allow';
      readonly toolName: string;
      readonly riskLevel: McpRiskLevel;
      readonly reason: string;
    }
  | {
      readonly decision: 'require_approval';
      readonly toolName: string;
      readonly riskLevel: McpRiskLevel;
      readonly reason: string;
      readonly approvalCard: McpApprovalCard;
    }
  | {
      readonly decision: 'deny';
      readonly code: McpDenyCode;
      readonly toolName: string;
      readonly reason: string;
      readonly missingScopes?: readonly string[];
    };

export interface McpInvocationRequest {
  readonly toolName: string;
  readonly principal: QuantPrincipal | null | undefined;
  readonly arguments?: Readonly<Record<string, unknown>>;
  readonly targetTenantId?: string;
  readonly approvalGrant?: McpApprovalGrant;
}

export interface McpPolicyEvaluatorOptions {
  /** Approval card validity window in milliseconds (default: 5 minutes) */
  readonly approvalTtlMs?: number;
  /** When true, all `write` tools also require an Approval Card */
  readonly requireApprovalForWrites?: boolean;
  /** Clock provider for deterministic testing */
  readonly now?: () => number;
}

const TOOL_NAME_RE = /^[a-z][a-z0-9._-]{2,95}$/;
const CROSS_TENANT_SCOPE = 'platform:cross-tenant';

/**
 * Check whether a principal's granted scopes satisfy a single required scope.
 * Supports exact matches (`mail:delete`) and explicit namespace wildcards (`mail:*`).
 * Fails closed on empty or malformed scopes.
 */
export function hasMatchingScope(
  grantedScopes: readonly string[],
  requiredScope: string,
): boolean {
  if (!requiredScope || grantedScopes.length === 0) {
    return false;
  }

  for (const granted of grantedScopes) {
    if (!granted) continue;
    if (granted === requiredScope) {
      return true;
    }
    if (granted.endsWith(':*')) {
      const prefix = granted.slice(0, -1); // keeps trailing ':'
      if (requiredScope.startsWith(prefix) && requiredScope.length > prefix.length) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Return any required scopes missing from the principal.
 */
export function findMissingScopes(
  grantedScopes: readonly string[],
  requiredScopes: readonly string[],
): string[] {
  return requiredScopes.filter((req) => !hasMatchingScope(grantedScopes, req));
}

/**
 * Fail-closed policy evaluator for all Quanty MCP tool invocations.
 */
export class McpPolicyEvaluator {
  private readonly tools = new Map<string, McpToolDefinition>();
  private readonly approvalTtlMs: number;
  private readonly requireApprovalForWrites: boolean;
  private readonly now: () => number;

  constructor(
    initialTools: readonly McpToolDefinition[] = [],
    options: McpPolicyEvaluatorOptions = {},
  ) {
    this.approvalTtlMs = options.approvalTtlMs ?? 5 * 60 * 1000;
    this.requireApprovalForWrites = options.requireApprovalForWrites ?? false;
    this.now = options.now ?? (() => Date.now());

    for (const tool of initialTools) {
      this.registerTool(tool);
    }
  }

  public registerTool(tool: McpToolDefinition): void {
    if (!TOOL_NAME_RE.test(tool.name)) {
      throw new Error(`Invalid MCP tool name "${tool.name}"`);
    }
    if (
      tool.riskLevel !== 'read' &&
      tool.riskLevel !== 'write' &&
      tool.riskLevel !== 'destructive'
    ) {
      throw new Error(`Invalid MCP riskLevel "${String(tool.riskLevel)}"`);
    }
    this.tools.set(tool.name, Object.freeze({ ...tool }));
  }

  public getTool(name: string): McpToolDefinition | undefined {
    return this.tools.get(name);
  }

  public listTools(appId?: QuantAppId | 'quant-platform'): readonly McpToolDefinition[] {
    const all = Array.from(this.tools.values());
    if (!appId) return all;
    return all.filter((tool) => tool.appId === appId);
  }

  /**
   * Evaluate a tool invocation against principal validity, tenant isolation,
   * scope requirements, and mandatory approval cards on destructive tools.
   */
  public evaluate(request: McpInvocationRequest): McpEvaluationDecision {
    const { principal, toolName } = request;

    // 1. Fail-closed on missing/invalid principal
    if (
      !principal ||
      typeof principal.sub !== 'string' ||
      principal.sub.trim().length === 0 ||
      typeof principal.tenantId !== 'string' ||
      principal.tenantId.trim().length === 0 ||
      !Array.isArray(principal.scopes)
    ) {
      return {
        decision: 'deny',
        code: 'INVALID_PRINCIPAL',
        toolName,
        reason: 'Missing or invalid QuantPrincipal (sub, tenantId, and scopes are required)',
      };
    }

    // 2. Fail-closed on unregistered tool
    const tool = this.tools.get(toolName);
    if (!tool) {
      return {
        decision: 'deny',
        code: 'UNKNOWN_TOOL',
        toolName,
        reason: `MCP tool "${toolName}" is not registered`,
      };
    }

    // 3. Enforce tenant isolation
    if (
      request.targetTenantId !== undefined &&
      request.targetTenantId !== principal.tenantId &&
      !hasMatchingScope(principal.scopes, CROSS_TENANT_SCOPE)
    ) {
      return {
        decision: 'deny',
        code: 'TENANT_MISMATCH',
        toolName: tool.name,
        reason: `Principal tenant "${principal.tenantId}" cannot invoke tool against tenant "${request.targetTenantId}"`,
      };
    }

    // 4. Enforce required scopes on QuantPrincipal
    const missingScopes = findMissingScopes(principal.scopes, tool.requiredScopes);
    if (missingScopes.length > 0) {
      return {
        decision: 'deny',
        code: 'INSUFFICIENT_SCOPE',
        toolName: tool.name,
        reason: `Principal lacks required scope(s): ${missingScopes.join(', ')}`,
        missingScopes,
      };
    }

    // 5. Enforce fail-closed Approval Cards for destructive tools (and gated writes)
    const needsApproval =
      tool.riskLevel === 'destructive' ||
      tool.requiresApprovalCard === true ||
      (this.requireApprovalForWrites && tool.riskLevel === 'write');

    if (needsApproval) {
      const grant = request.approvalGrant;
      const nowMs = this.now();

      if (!grant) {
        const approvalCard: McpApprovalCard = {
          approvalId: generateUuidV7(nowMs),
          toolName: tool.name,
          appId: tool.appId,
          riskLevel: tool.riskLevel,
          principalSub: principal.sub,
          tenantId: request.targetTenantId ?? principal.tenantId,
          summary: `${tool.description} [${tool.riskLevel.toUpperCase()}]`,
          argumentsPreview: request.arguments ? { ...request.arguments } : {},
          ...(tool.estimatedCredits !== undefined
            ? { estimatedCredits: tool.estimatedCredits }
            : {}),
          issuedAt: new Date(nowMs).toISOString(),
          expiresAt: new Date(nowMs + this.approvalTtlMs).toISOString(),
        };

        return {
          decision: 'require_approval',
          toolName: tool.name,
          riskLevel: tool.riskLevel,
          reason: `Explicit human Approval Card required before executing ${tool.riskLevel} tool "${tool.name}"`,
          approvalCard,
        };
      }

      // Strictly verify the submitted approval grant — fail closed on any mismatch or expiry
      const expectedTenant = request.targetTenantId ?? principal.tenantId;
      if (
        !grant.approvalId ||
        grant.toolName !== tool.name ||
        grant.approvedBy !== principal.sub ||
        grant.tenantId !== expectedTenant
      ) {
        return {
          decision: 'deny',
          code: 'INVALID_APPROVAL_GRANT',
          toolName: tool.name,
          reason:
            'Approval grant does not match the toolName, approving principal, or target tenant',
        };
      }

      const expiresMs = Date.parse(grant.expiresAt);
      const approvedMs = Date.parse(grant.approvedAt);
      if (Number.isNaN(expiresMs) || Number.isNaN(approvedMs)) {
        return {
          decision: 'deny',
          code: 'INVALID_APPROVAL_GRANT',
          toolName: tool.name,
          reason: 'Approval grant contains invalid timestamps',
        };
      }
      if (approvedMs > nowMs + 5_000) {
        return {
          decision: 'deny',
          code: 'INVALID_APPROVAL_GRANT',
          toolName: tool.name,
          reason: 'Approval grant approvedAt timestamp cannot be in the future',
        };
      }
      if (nowMs >= expiresMs) {
        return {
          decision: 'deny',
          code: 'APPROVAL_EXPIRED',
          toolName: tool.name,
          reason: `Approval grant "${grant.approvalId}" expired at ${grant.expiresAt}`,
        };
      }

      return {
        decision: 'allow',
        toolName: tool.name,
        riskLevel: tool.riskLevel,
        reason: `Verified approval grant "${grant.approvalId}" for ${tool.riskLevel} tool "${tool.name}"`,
      };
    }

    return {
      decision: 'allow',
      toolName: tool.name,
      riskLevel: tool.riskLevel,
      reason: `Authorized ${tool.riskLevel} tool "${tool.name}" for principal "${principal.sub}"`,
    };
  }
}
