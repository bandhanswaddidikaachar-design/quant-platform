import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { OpenSandboxRunner } from '../../spikes/opensandbox/runner.mjs';
import { validateSandboxSpec } from '../../spikes/opensandbox/spec.mjs';

export const DESTRUCTIVE_ACTION_TYPES = new Set([
  'delete',
  'purchase',
  'send',
  'permission_change',
  'credential_rotate',
]);

function constantTimeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * Phase 5 I1 — Productionized Sandbox Service (SPEC §9.2, PLAN §6.1 I1):
 * - Defaults strictly to `mode: 'docker'` (fail closed — never runs host code by default).
 * - Destructive actions require an out-of-band, server-issued, single-use random approval token
 *   bound to session + tenant + approver + actionType + target (NEVER echoed on denial!).
 * - Enforces per-tenant concurrency quotas, session TTL expiry, recording/audit trails, and teardown cleanup.
 */
export class QuantSandboxService {
  constructor(options = {}) {
    this.maxConcurrentPerTenant = options.maxConcurrentPerTenant ?? 3;
    this.defaultSessionTtlMs = options.defaultSessionTtlMs ?? 300_000;
    this.now = options.now ?? (() => Date.now());
    this.runner = new OpenSandboxRunner({
      mode: options.mode ?? 'docker',
      allowUnsafeLocalTestOnly: Boolean(options.allowUnsafeLocalTestOnly ?? false),
    });
    this.sessions = new Map();
    this.pendingApprovals = new Map();
    this.auditLog = [];
  }

  createSession({ tenantId, workspaceId, tenantWorkspaceRoot = null, ttlMs = this.defaultSessionTtlMs }) {
    if (!tenantId || !workspaceId) {
      return { ok: false, code: 'SANDBOX_INVALID_SPEC', detail: 'tenantId and workspaceId required' };
    }
    this._expireStale();
    const activeForTenant = [...this.sessions.values()].filter(
      (s) => s.tenantId === tenantId && s.status === 'ACTIVE',
    ).length;
    if (activeForTenant >= this.maxConcurrentPerTenant) {
      return {
        ok: false,
        code: 'SANDBOX_QUOTA_EXCEEDED',
        detail: `tenant "${tenantId}" reached max concurrent sandboxes (${this.maxConcurrentPerTenant})`,
      };
    }
    const sessionId = `sbx_${randomUUID()}`;
    const record = {
      sessionId,
      tenantId,
      workspaceId,
      tenantWorkspaceRoot,
      status: 'ACTIVE',
      recordingId: `rec_${randomUUID()}`,
      createdAtMs: this.now(),
      expiresAtMs: this.now() + ttlMs,
      events: [],
    };
    this.sessions.set(sessionId, record);
    this.runner.registerSession(sessionId, tenantId);
    this.auditLog.push({ event: 'SESSION_CREATED', sessionId, tenantId, recordingId: record.recordingId });
    return { ok: true, session: record };
  }

  _expireStale() {
    const t = this.now();
    for (const s of this.sessions.values()) {
      if (s.status === 'ACTIVE' && s.expiresAtMs <= t) {
        s.status = 'EXPIRED';
        this.runner.removeSession(s.sessionId);
        this.auditLog.push({ event: 'SESSION_EXPIRED', sessionId: s.sessionId, tenantId: s.tenantId });
      }
    }
  }

  _requireActiveSession(sessionId, tenantId) {
    this._expireStale();
    const s = this.sessions.get(sessionId);
    if (!s) return { ok: false, code: 'SANDBOX_SESSION_NOT_FOUND', detail: `unknown session ${sessionId}` };
    if (s.tenantId !== tenantId) {
      this.auditLog.push({ event: 'CROSS_TENANT_DENIED', sessionId, requestedTenantId: tenantId });
      return { ok: false, code: 'SANDBOX_TENANT_MISMATCH', detail: 'cross-tenant sandbox access denied' };
    }
    if (s.status !== 'ACTIVE') {
      return { ok: false, code: 'SANDBOX_SESSION_EXPIRED', detail: `session ${sessionId} is ${s.status}` };
    }
    return { ok: true, session: s };
  }

  /**
   * Out-of-band human/policy approval issuance. Returns a single-use random token
   * bound strictly to sessionId + tenantId + actionType + target + approverId.
   */
  issueDestructiveApproval({ sessionId, tenantId, approverId, actionType, target, ttlMs = 60_000 }) {
    const gate = this._requireActiveSession(sessionId, tenantId);
    if (!gate.ok) return gate;
    if (!approverId || typeof approverId !== 'string') {
      return { ok: false, code: 'OPERATOR_APPROVER_REQUIRED', detail: 'authenticated approverId required' };
    }
    const approvalId = `appr_${randomUUID()}`;
    const approvalToken = randomBytes(32).toString('hex');
    this.pendingApprovals.set(approvalId, {
      approvalId,
      approvalToken,
      sessionId,
      tenantId,
      approverId,
      actionType,
      target,
      expiresAtMs: this.now() + ttlMs,
      used: false,
    });
    this.auditLog.push({ event: 'DESTRUCTIVE_APPROVAL_ISSUED', approvalId, sessionId, tenantId, approverId, actionType, target });
    return { ok: true, approvalId, approvalToken };
  }

  async executeCommand({ sessionId, tenantId, spec, command }) {
    const gate = this._requireActiveSession(sessionId, tenantId);
    if (!gate.ok) return gate;

    const fullSpec = {
      ...spec,
      tenantId,
      sessionId,
      tenantWorkspaceRoot: gate.session.tenantWorkspaceRoot ?? spec.tenantWorkspaceRoot,
    };
    const validated = validateSandboxSpec(fullSpec);
    if (!validated.ok) return validated;

    const res = await this.runner.run(fullSpec, command);
    if (!res.ok) return res;

    gate.session.events.push({
      type: 'COMMAND',
      command: command[0],
      exitCode: res.exitCode ?? 1,
      artifactCount: res.artifacts?.length ?? 0,
      atMs: this.now(),
    });
    return { ...res, recordingId: gate.session.recordingId };
  }

  executeOperatorAction({ sessionId, tenantId, actionType, target, approvalId, approvalToken }) {
    const gate = this._requireActiveSession(sessionId, tenantId);
    if (!gate.ok) return gate;

    if (DESTRUCTIVE_ACTION_TYPES.has(actionType)) {
      const rec = approvalId ? this.pendingApprovals.get(approvalId) : null;
      const valid =
        rec !== null &&
        rec !== undefined &&
        !rec.used &&
        rec.expiresAtMs > this.now() &&
        rec.sessionId === sessionId &&
        rec.tenantId === tenantId &&
        rec.actionType === actionType &&
        rec.target === target &&
        constantTimeEquals(rec.approvalToken, approvalToken);

      if (!valid) {
        this.auditLog.push({
          event: 'DESTRUCTIVE_ACTION_BLOCKED',
          sessionId,
          tenantId,
          actionType,
          target,
        });
        return {
          ok: false,
          code: 'OPERATOR_CONFIRMATION_REQUIRED',
          detail: `destructive action "${actionType}" on "${target}" requires an out-of-band single-use approval token`,
        };
      }
      rec.used = true;
      this.pendingApprovals.delete(approvalId);
    }

    const entry = {
      type: 'OPERATOR_ACTION',
      actionType,
      target,
      confirmed: DESTRUCTIVE_ACTION_TYPES.has(actionType),
      atMs: this.now(),
    };
    gate.session.events.push(entry);
    this.auditLog.push({
      event: 'OPERATOR_ACTION_RECORDED',
      sessionId,
      tenantId,
      recordingId: gate.session.recordingId,
      actionType,
      target,
    });
    return { ok: true, recordingId: gate.session.recordingId, entry };
  }

  teardownSession(sessionId, tenantId) {
    const gate = this._requireActiveSession(sessionId, tenantId);
    if (!gate.ok) return gate;
    gate.session.status = 'TORN_DOWN';
    this.runner.removeSession(sessionId);
    for (const [id, appr] of this.pendingApprovals.entries()) {
      if (appr.sessionId === sessionId) this.pendingApprovals.delete(id);
    }
    this.auditLog.push({ event: 'SESSION_TORN_DOWN', sessionId, tenantId });
    return { ok: true, sessionId };
  }
}
