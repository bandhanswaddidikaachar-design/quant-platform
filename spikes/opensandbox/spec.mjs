import fs from 'node:fs';
import path from 'node:path';

export const SANDBOX_LIMITS = Object.freeze({
  minCpu: 0.1,
  maxCpu: 4,
  minMemMiB: 32,
  maxMemMiB: 2048,
  defaultPidsLimit: 64,
  maxPidsLimit: 256,
  defaultTimeoutMs: 10_000,
  maxTimeoutMs: 120_000,
  defaultMaxOutputBytes: 262_144,
  maxOutputBytesCap: 1_048_576,
});

// Strict OCI image reference pinned by immutable SHA-256 digest (never starts with '-', never :latest).
const PINNED_IMAGE_RE = /^[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9._-]+)?@sha256:[a-f0-9]{64}$/;

const FORBIDDEN_MOUNT_PATTERNS = [
  /docker\.sock/i,
  /docker_engine/i,
  /^\/(?:proc|sys|dev|etc|root|boot|var\/run)(?:\/|$)/i,
  /^\/$/,
  /^[A-Za-z]:\\?$/,
  /^[A-Za-z]:\\(?:Windows|Program Files|Users\\[^\\]+\\\.(?:ssh|aws|gnupg))/i,
  /(?:^|[\\/])\.\.(?:[\\/]|$)/,
];

const RAW_SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}/,
  /\bghp_[A-Za-z0-9_]{36,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
];

const FORBIDDEN_ENV_KEY_RE = /(?:API_KEY|SECRET|PRIVATE_KEY|PASSWORD|ACCESS_TOKEN)$/i;

function deny(code, detail) {
  return { ok: false, code, detail };
}

function canonicalizePath(target) {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isStrictlyInside(rootPath, candidatePath) {
  const ci = process.platform === 'win32';
  const r = ci ? rootPath.toLowerCase() : rootPath;
  const c = ci ? candidatePath.toLowerCase() : candidatePath;
  if (c === r) return true;
  const prefix = r.endsWith(path.sep) ? r : `${r}${path.sep}`;
  return c.startsWith(prefix);
}

export function validateSandboxSpec(spec) {
  if (!spec || typeof spec !== 'object') {
    return deny('SANDBOX_INVALID_SPEC', 'spec must be an object');
  }
  if (typeof spec.tenantId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(spec.tenantId)) {
    return deny('SANDBOX_INVALID_SPEC', 'tenantId is required and must be safe alphanumeric');
  }
  if (typeof spec.sessionId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(spec.sessionId)) {
    return deny('SANDBOX_INVALID_SPEC', 'sessionId is required');
  }
  if (typeof spec.image !== 'string' || !PINNED_IMAGE_RE.test(spec.image)) {
    return deny(
      'SANDBOX_INVALID_SPEC',
      'image must be a valid digest-pinned OCI reference (<repo>@sha256:<64-hex>); flags and :latest are forbidden',
    );
  }

  const cpu = spec.cpu ?? 0.5;
  const memMiB = spec.memMiB ?? 256;
  const pidsLimit = spec.pidsLimit ?? SANDBOX_LIMITS.defaultPidsLimit;
  const timeoutMs = spec.timeoutMs ?? SANDBOX_LIMITS.defaultTimeoutMs;
  const maxOutputBytes = spec.maxOutputBytes ?? SANDBOX_LIMITS.defaultMaxOutputBytes;

  if (typeof cpu !== 'number' || cpu < SANDBOX_LIMITS.minCpu || cpu > SANDBOX_LIMITS.maxCpu) {
    return deny('SANDBOX_LIMIT_EXCEEDED', `cpu must be between ${SANDBOX_LIMITS.minCpu} and ${SANDBOX_LIMITS.maxCpu}`);
  }
  if (!Number.isInteger(memMiB) || memMiB < SANDBOX_LIMITS.minMemMiB || memMiB > SANDBOX_LIMITS.maxMemMiB) {
    return deny('SANDBOX_LIMIT_EXCEEDED', `memMiB must be an integer between ${SANDBOX_LIMITS.minMemMiB} and ${SANDBOX_LIMITS.maxMemMiB}`);
  }
  if (!Number.isInteger(pidsLimit) || pidsLimit < 8 || pidsLimit > SANDBOX_LIMITS.maxPidsLimit) {
    return deny('SANDBOX_LIMIT_EXCEEDED', `pidsLimit must be 8..${SANDBOX_LIMITS.maxPidsLimit}`);
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > SANDBOX_LIMITS.maxTimeoutMs) {
    return deny('SANDBOX_LIMIT_EXCEEDED', `timeoutMs must be 100..${SANDBOX_LIMITS.maxTimeoutMs}`);
  }
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 256 || maxOutputBytes > SANDBOX_LIMITS.maxOutputBytesCap) {
    return deny('SANDBOX_LIMIT_EXCEEDED', `maxOutputBytes must be 256..${SANDBOX_LIMITS.maxOutputBytesCap}`);
  }

  // Network policy: fail-closed 'none' only unless an explicit enforced egress proxy is declared.
  const network = spec.network ?? 'none';
  if (network !== 'none') {
    if (
      typeof network !== 'object' ||
      network === null ||
      network.egressProxyEnforced !== true ||
      !Array.isArray(network.allowlist) ||
      network.allowlist.length === 0 ||
      network.allowlist.some((h) => typeof h !== 'string' || !/^[a-z0-9.-]+$/i.test(h))
    ) {
      return deny(
        'SANDBOX_NETWORK_DENIED',
        'only network="none" or egressProxyEnforced=true with explicit hostname allowlist is permitted',
      );
    }
  }

  // Mount policy: require tenantWorkspaceRoot containment whenever mounts are present.
  const mounts = Array.isArray(spec.mounts) ? spec.mounts : [];
  let canonicalTenantRoot = null;
  if (mounts.length > 0) {
    if (typeof spec.tenantWorkspaceRoot !== 'string' || spec.tenantWorkspaceRoot.trim() === '') {
      return deny('SANDBOX_MOUNT_DENIED', 'tenantWorkspaceRoot is required whenever mounts are supplied');
    }
    canonicalTenantRoot = canonicalizePath(spec.tenantWorkspaceRoot);
  }

  const normalizedMounts = [];
  for (const m of mounts) {
    if (!m || typeof m.src !== 'string' || typeof m.dst !== 'string' || !['ro', 'rw'].includes(m.mode)) {
      return deny('SANDBOX_MOUNT_DENIED', 'malformed mount descriptor');
    }
    const checkTargets = [m.src.trim(), m.dst.trim()];
    for (const target of checkTargets) {
      if (FORBIDDEN_MOUNT_PATTERNS.some((pat) => pat.test(target))) {
        return deny('SANDBOX_MOUNT_DENIED', `forbidden mount path: ${target}`);
      }
    }
    if (m.dst !== '/workspace' && !m.dst.startsWith('/workspace/')) {
      return deny('SANDBOX_MOUNT_DENIED', `guest mount target must be /workspace or inside /workspace/ (got ${m.dst})`);
    }
    const canonicalSrc = canonicalizePath(m.src);
    if (!isStrictlyInside(canonicalTenantRoot, canonicalSrc)) {
      return deny(
        'SANDBOX_MOUNT_DENIED',
        `mount source "${canonicalSrc}" escapes tenantWorkspaceRoot "${canonicalTenantRoot}"`,
      );
    }
    normalizedMounts.push({ src: canonicalSrc, dst: m.dst, mode: m.mode });
  }

  // Env secret policy: deny secret-named keys and raw secret values.
  const env = spec.env && typeof spec.env === 'object' ? spec.env : {};
  for (const [k, v] of Object.entries(env)) {
    const strVal = String(v ?? '');
    if (FORBIDDEN_ENV_KEY_RE.test(k) || RAW_SECRET_PATTERNS.some((pat) => pat.test(strVal))) {
      return deny('SANDBOX_SECRET_DENIED', `raw secret material forbidden in sandbox env key "${k}"`);
    }
  }

  return {
    ok: true,
    normalized: {
      tenantId: spec.tenantId,
      sessionId: spec.sessionId,
      image: spec.image,
      cpu,
      memMiB,
      pidsLimit,
      timeoutMs,
      maxOutputBytes,
      network,
      tenantWorkspaceRoot: canonicalTenantRoot,
      mounts: normalizedMounts,
      env,
    },
  };
}

export function buildDockerRunArgs(spec, command) {
  const checked = validateSandboxSpec(spec);
  if (!checked.ok) {
    return checked;
  }
  if (!Array.isArray(command) || command.length === 0 || command.some((c) => typeof c !== 'string')) {
    return deny('SANDBOX_INVALID_SPEC', 'command must be a non-empty string array');
  }
  const s = checked.normalized;
  const args = [
    'run',
    '--rm',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--user=65534:65534',
    `--cpus=${s.cpu}`,
    `--memory=${s.memMiB}m`,
    `--pids-limit=${s.pidsLimit}`,
    '--tmpfs=/tmp:rw,noexec,nosuid,size=64m',
    `--label=quant.tenant=${s.tenantId}`,
    `--label=quant.session=${s.sessionId}`,
    '--workdir=/workspace',
  ];

  if (s.network === 'none') {
    args.push('--network=none');
  } else {
    args.push('--network=quant-sandbox-egress-proxy');
  }

  for (const m of s.mounts) {
    args.push('--mount', `type=bind,source=${m.src},target=${m.dst}${m.mode === 'ro' ? ',readonly' : ''}`);
  }

  for (const [k, v] of Object.entries(s.env)) {
    args.push('-e', `${k}=${v}`);
  }

  args.push(s.image, ...command);
  return { ok: true, args, spec: s };
}
