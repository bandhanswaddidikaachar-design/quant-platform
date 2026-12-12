# OpenSandbox Phase 2 Spike (`spikes/opensandbox/`)

Implements SPEC §9.2 (`SandboxSpec` / `SandboxResult`) and PLAN §3.3 D1 escape-baseline verification for `opensandbox-group/OpenSandbox` (`Apache-2.0`, `release-1.3.0`).

- `spec.mjs`: Fail-closed validator and hardened Docker argument generator (`--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--user=65534:65534`, `--network=none`, `--pids-limit`, `--cpus`, `--memory`, forbidden mount/secret rejection).
- `runner.mjs`: Executes commands with timeout teardown, stdout/stderr truncation cap, SHA-256 artifact hashing, cross-tenant attach denial, and append-only audit events. Explicitly labels `backend: 'policy-dry-run-local'` vs `'docker'`.
- `compose.spike.yaml`: Loopback-only hardened spike compose manifest.

## Verification

```bash
node --test tests/sandbox/opensandbox-baseline.test.mjs
docker compose -f spikes/opensandbox/compose.spike.yaml config --quiet
```
