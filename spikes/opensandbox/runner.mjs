import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildDockerRunArgs, validateSandboxSpec } from './spec.mjs';

function hashWorkspaceArtifacts(workspaceDir) {
  if (!workspaceDir || !fs.existsSync(workspaceDir)) return [];
  const artifacts = [];
  function walk(dir, relPrefix) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        const buf = fs.readFileSync(full);
        artifacts.push({
          path: rel,
          bytes: buf.length,
          sha256: createHash('sha256').update(buf).digest('hex'),
        });
      }
    }
  }
  walk(workspaceDir, '');
  return artifacts;
}

function redactArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-e' && i + 1 < args.length) {
      const pair = String(args[i + 1]);
      const eq = pair.indexOf('=');
      out.push('-e', eq > 0 ? `${pair.slice(0, eq)}=[REDACTED]` : '[REDACTED]');
      i += 1;
    } else {
      out.push(args[i]);
    }
  }
  return out;
}

export class OpenSandboxRunner {
  constructor({ mode = 'docker', allowUnsafeLocalTestOnly = false } = {}) {
    this.mode = mode; // defaults strictly to 'docker' (fail closed!)
    this.allowUnsafeLocalTestOnly = Boolean(allowUnsafeLocalTestOnly);
    this.sessions = new Map();
    this.auditLog = [];
  }

  registerSession(sessionId, tenantId) {
    this.sessions.set(sessionId, { tenantId, createdAt: Date.now() });
  }

  removeSession(sessionId) {
    this.sessions.delete(sessionId);
  }

  attach(sessionId, tenantId) {
    const record = this.sessions.get(sessionId);
    if (!record) {
      return { ok: false, code: 'SANDBOX_SESSION_NOT_FOUND', detail: `unknown session ${sessionId}` };
    }
    if (record.tenantId !== tenantId) {
      this.auditLog.push({
        event: 'ATTACH_DENIED',
        sessionId,
        requestedTenantId: tenantId,
        reason: 'SANDBOX_TENANT_MISMATCH',
      });
      return { ok: false, code: 'SANDBOX_TENANT_MISMATCH', detail: 'cross-tenant sandbox attach is forbidden' };
    }
    return { ok: true, sessionId, tenantId };
  }

  async run(spec, command) {
    if (this.mode !== 'docker' && !this.allowUnsafeLocalTestOnly) {
      return {
        ok: false,
        code: 'SANDBOX_DOCKER_REQUIRED',
        detail: 'Host execution is disabled; mode="docker" is mandatory outside explicit test harnesses',
      };
    }

    const validated = validateSandboxSpec(spec);
    if (!validated.ok) {
      this.auditLog.push({
        event: 'RUN_DENIED',
        tenantId: spec?.tenantId ?? 'unknown',
        sessionId: spec?.sessionId ?? 'unknown',
        code: validated.code,
      });
      return validated;
    }

    const built = buildDockerRunArgs(spec, command);
    if (!built.ok) return built;

    const s = built.spec;
    this.registerSession(s.sessionId, s.tenantId);

    const workspaceMount = s.mounts.find((m) => m.dst === '/workspace');
    const cwd = workspaceMount ? workspaceMount.src : process.cwd();

    const start = Date.now();
    const bin = this.mode === 'docker' ? 'docker' : command[0];
    const argv = this.mode === 'docker' ? built.args : command.slice(1);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (payload) => {
        if (settled) return;
        settled = true;
        resolve(payload);
      };

      const child = spawn(bin, argv, {
        cwd,
        env: this.mode === 'docker' ? { PATH: process.env.PATH ?? '' } : { PATH: process.env.PATH ?? '', ...s.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      let stdoutBuf = Buffer.alloc(0);
      let stderrBuf = Buffer.alloc(0);
      let outputTruncated = false;
      let timedOut = false;

      const appendCapped = (current, chunk) => {
        const remaining = s.maxOutputBytes - current.length;
        if (remaining <= 0) {
          outputTruncated = true;
          return current;
        }
        if (chunk.length > remaining) {
          outputTruncated = true;
          return Buffer.concat([current, chunk.subarray(0, remaining)]);
        }
        return Buffer.concat([current, chunk]);
      };

      child.stdout.on('data', (chunk) => {
        stdoutBuf = appendCapped(stdoutBuf, chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderrBuf = appendCapped(stderrBuf, chunk);
      });

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
      }, s.timeoutMs);

      child.on('error', (err) => {
        clearTimeout(timer);
        this.auditLog.push({
          event: 'RUN_SPAWN_ERROR',
          backend: this.mode,
          tenantId: s.tenantId,
          sessionId: s.sessionId,
          code: err?.code ?? 'SPAWN_ERROR',
        });
        finish({
          ok: false,
          code: 'SANDBOX_SPAWN_FAILED',
          detail: `failed to spawn sandbox runtime (${err?.code ?? 'error'})`,
        });
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        const durationMs = Date.now() - start;
        const artifacts = workspaceMount ? hashWorkspaceArtifacts(cwd) : [];
        this.auditLog.push({
          event: timedOut ? 'RUN_TIMEOUT_TEARDOWN' : 'RUN_COMPLETED',
          backend: this.mode,
          tenantId: s.tenantId,
          sessionId: s.sessionId,
          exitCode: timedOut ? 124 : (code ?? 1),
          durationMs,
          outputTruncated,
          artifactCount: artifacts.length,
        });
        finish({
          ok: true,
          backend: this.mode,
          dockerArgs: redactArgs(built.args),
          exitCode: timedOut ? 124 : (code ?? 1),
          timedOut,
          outputTruncated,
          stdout: stdoutBuf.toString('utf8'),
          stderr: stderrBuf.toString('utf8'),
          durationMs,
          artifacts,
        });
      });
    });
  }
}
