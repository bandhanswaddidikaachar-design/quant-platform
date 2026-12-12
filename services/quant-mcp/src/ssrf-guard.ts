// ============================================================================
// QuantOS v3.0 — QuantMCP SSRF & Destination Guard (SPEC §4.9)
// ============================================================================
//
// FAIL-CLOSED RULES:
//   1. Only `https://` targets are allowed, plus `http://127.0.0.1` when the
//      connector explicitly opts in via `allowLoopbackFixture: true` AND the
//      request matches the registered port AND path prefix exactly.
//   2. The target host MUST appear in the connector's explicit
//      `destinationAllowlist` (exact hostname or `*.suffix` wildcard).
//   3. Private / loopback / link-local / cloud-metadata IP literals are blocked
//      BEFORE any transport call:
//        IPv4 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8,
//             169.254.0.0/16 (AWS/GCP/Azure IMDS), 172.16.0.0/12,
//             192.168.0.0/16
//        IPv6 ::, ::1, fc00::/7, fe80::/10, ::ffff:* (IPv4-mapped)
//      plus `localhost`, `*.localhost`, `*.local`, `*.internal`, and the known
//      metadata hostname `metadata.google.internal`.
//   4. URLs carrying embedded credentials (`user:pass@`) are rejected.
//   5. Redirects are NEVER followed by the built-in HTTP transport.
//
// The guard throws typed `SSRF_BLOCKED` / `DESTINATION_NOT_ALLOWED` errors whose
// messages never contain caller credentials.

import { isIP } from 'node:net';
import {
  McpError,
  type LoopbackFixturePolicy,
} from './types.js';

export interface DestinationPolicy {
  readonly baseUrl: string;
  readonly destinationAllowlist: readonly string[];
  readonly allowLoopbackFixture?: boolean;
  readonly loopbackFixture?: LoopbackFixturePolicy;
}

const BLOCKED_EXACT_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
]);

function normalizeHost(rawHostname: string): string {
  const trimmed = rawHostname.trim().toLowerCase();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return true;
  const a = Number.parseInt(parts[0] ?? '', 10);
  const b = Number.parseInt(parts[1] ?? '', 10);
  if (!Number.isInteger(a) || !Number.isInteger(b)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 240) return true;
  return false;
}

function isPrivateIPv6(ip: string): boolean {
  const h = ip.toLowerCase();
  if (h === '::' || h === '::1') return true;
  if (h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb')) {
    return true; // fe80::/10 link-local
  }
  if (h.startsWith('fc') || h.startsWith('fd')) return true; // fc00::/7 unique-local
  if (h.startsWith('::ffff:')) {
    // IPv4-mapped: only allow if the mapped literal is a public IPv4 address.
    const mapped = h.slice('::ffff:'.length);
    return isIP(mapped) === 4 ? isPrivateIPv4(mapped) : true;
  }
  if (h.startsWith('::')) return true;
  return false;
}

/** Returns a human-readable block reason, or `null` when the IP is public. */
export function classifyBlockedHost(hostname: string): string | null {
  const host = normalizeHost(hostname);
  if (host.length === 0) return 'empty hostname';
  if (BLOCKED_EXACT_HOSTNAMES.has(host)) return 'blocked hostname (localhost/metadata)';
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return 'blocked private hostname suffix';
  }

  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    return isPrivateIPv4(host) ? 'private/loopback/link-local IPv4 target' : null;
  }
  if (ipVersion === 6) {
    return isPrivateIPv6(host) ? 'private/loopback/link-local IPv6 target' : null;
  }
  return null;
}

function isLoopbackLiteral(host: string): boolean {
  return host === '127.0.0.1' || host === '::1';
}

function matchAllowlist(hostname: string, allowlist: readonly string[]): boolean {
  const host = normalizeHost(hostname);
  const hostIsIp = isIP(host) !== 0;

  for (const rawEntry of allowlist) {
    const entry = normalizeHost(rawEntry);
    if (!entry) continue;
    if (entry === host) return true;
    if (!hostIsIp && entry.startsWith('*.')) {
      const suffix = entry.slice(1); // keeps leading dot
      if (host.endsWith(suffix) && host.length > suffix.length) {
        return true;
      }
    }
  }
  return false;
}

function loopbackFixtureMatches(policy: DestinationPolicy, url: URL): boolean {
  if (policy.allowLoopbackFixture !== true || policy.loopbackFixture === undefined) {
    return false;
  }
  if (url.protocol !== 'http:') return false;
  if (url.username !== '' || url.password !== '') return false;
  if (url.port !== String(policy.loopbackFixture.port)) return false;
  return url.pathname.startsWith(policy.loopbackFixture.pathPrefix);
}

/** Parse a target URL without leaking credentials in the error message. */
function parseTarget(rawUrl: string): URL {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new McpError('DESTINATION_NOT_ALLOWED', 'Target URL is required');
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new McpError('DESTINATION_NOT_ALLOWED', 'Target URL is not a valid absolute URL');
  }
  if (url.username !== '' || url.password !== '') {
    throw new McpError('DESTINATION_NOT_ALLOWED', 'Target URL must not embed credentials');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new McpError('DESTINATION_NOT_ALLOWED', `Unsupported target protocol "${url.protocol}"`);
  }
  return url;
}

/**
 * Validate `targetUrl` against a connector's destination policy.
 * Returns the parsed URL or throws a typed, credential-free error.
 */
export function assertDestinationAllowed(policy: DestinationPolicy, targetUrl: string): URL {
  const url = parseTarget(targetUrl);
  const host = normalizeHost(url.hostname);

  const blockedReason = classifyBlockedHost(host);
  if (blockedReason !== null) {
    if (isLoopbackLiteral(host) && loopbackFixtureMatches(policy, url)) {
      return url;
    }
    throw new McpError('SSRF_BLOCKED', `SSRF blocked: ${blockedReason}`, { host });
  }

  if (url.protocol !== 'https:') {
    throw new McpError(
      'DESTINATION_NOT_ALLOWED',
      'Only https:// targets are allowed (http:// is limited to explicit loopback fixtures)',
      { host },
    );
  }

  if (!matchAllowlist(host, policy.destinationAllowlist)) {
    throw new McpError(
      'DESTINATION_NOT_ALLOWED',
      `Destination host "${host}" is not in the connector allowlist`,
      { host },
    );
  }

  return url;
}

/** Sanitized host (no scheme, no port, no credentials) for audit records. */
export function describeTargetHost(targetUrl: string): string {
  try {
    return normalizeHost(new URL(targetUrl).hostname);
  } catch {
    return 'invalid';
  }
}
