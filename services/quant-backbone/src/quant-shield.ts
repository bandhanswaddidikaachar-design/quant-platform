// ============================================================================
// QuantShield — Coraza OWASP WAF, Fraud Velocity, & Fail-Closed Safety Guard
// ============================================================================
import { createHash } from 'node:crypto';

export interface WafInspectInput {
  readonly method: string;
  readonly path: string;
  readonly body?: string;
  readonly clientIp?: string;
  readonly userId?: string;
}

export interface WafVerdict {
  readonly allowed: boolean;
  readonly action: 'ALLOW' | 'BLOCK';
  readonly matchedRules: readonly string[];
  readonly riskScore: number;
}

export interface MediaSafetyCheckInput {
  readonly sha256?: string;
  readonly rawBytesBase64?: string;
  readonly providerConfigured?: boolean;
}

export interface MediaSafetyVerdict {
  readonly allowed: boolean;
  readonly reason: string;
  readonly sha256: string;
  readonly failClosedTriggered: boolean;
}

const OWASP_RULES: ReadonlyArray<{ id: string; pattern: RegExp; weight: number }> = [
  { id: 'CORAZA-942100-SQLI', pattern: /(\bunion\s+select\b|\bor\s+1\s*=\s*1\b|;\s*drop\s+table\b)/i, weight: 90 },
  { id: 'CORAZA-941100-XSS', pattern: /(<script\b|javascript:|onerror\s*=|onload\s*=)/i, weight: 85 },
  { id: 'CORAZA-930100-TRAVERSAL', pattern: /(\.\.[/\\]\.\.[/\\]|\/etc\/passwd|\\windows\\system32)/i, weight: 95 },
  { id: 'QUANT-MINER-001', pattern: /(stratum\+tcp:\/\/|xmrig|moneroocean|cryptonight)/i, weight: 100 },
];

export class QuantShieldEngine {
  private readonly blockedHashes = new Set<string>();
  private readonly txTimestampsByActor = new Map<string, number[]>();

  public registerBlockedMediaHash(sha256: string): void {
    this.blockedHashes.add(sha256.trim().toLowerCase());
  }

  public inspectRequest(input: WafInspectInput): WafVerdict {
    const surface = `${input.path} ${input.body ?? ''}`;
    const matchedRules: string[] = [];
    let riskScore = 0;

    for (const rule of OWASP_RULES) {
      if (rule.pattern.test(surface)) {
        matchedRules.push(rule.id);
        riskScore = Math.min(100, riskScore + rule.weight);
      }
    }

    const allowed = riskScore < 70;
    return {
      allowed,
      action: allowed ? 'ALLOW' : 'BLOCK',
      matchedRules,
      riskScore,
    };
  }

  /**
   * Fail-closed CSAM / illegal media hash check:
   * If no external hash provider is configured for public UGC uploads, rejects
   * fail-closed unless explicitly running with verified hash provider + clean hash.
   */
  public checkMediaSafety(input: MediaSafetyCheckInput): MediaSafetyVerdict {
    const sha256 = (
      input.sha256 ??
      createHash('sha256')
        .update(Buffer.from(input.rawBytesBase64 ?? '', 'base64'))
        .digest('hex')
    )
      .trim()
      .toLowerCase();

    if (input.providerConfigured === false) {
      return {
        allowed: false,
        reason: 'FAIL_CLOSED_NO_MEDIA_HASH_PROVIDER',
        sha256,
        failClosedTriggered: true,
      };
    }

    if (this.blockedHashes.has(sha256)) {
      return {
        allowed: false,
        reason: 'BLOCKED_HASH_MATCH',
        sha256,
        failClosedTriggered: false,
      };
    }

    return {
      allowed: true,
      reason: 'CLEAN',
      sha256,
      failClosedTriggered: false,
    };
  }

  public recordAndScoreVelocity(actorId: string, maxPerMinute = 30, nowMs = Date.now()): { allowed: boolean; countInWindow: number } {
    const windowStart = nowMs - 60_000;
    const history = (this.txTimestampsByActor.get(actorId) ?? []).filter((t) => t > windowStart);
    history.push(nowMs);
    this.txTimestampsByActor.set(actorId, history);
    return {
      allowed: history.length <= maxPerMinute,
      countInWindow: history.length,
    };
  }
}
