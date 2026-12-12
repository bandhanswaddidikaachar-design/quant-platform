# QuantSandbox Security Comparison & Verdict (`OpenSandbox` vs `SPACE` vs `crabbox`)

**Date:** 2026-12-12  
**Phase:** Phase 2 Wave 2B (Agent D2, PLAN §3.3 / SPEC §9.2)  
**Companion:** `spikes/opensandbox/` (D1 executable policy & escape baseline) · `spikes/space/NOTES.md` (read-only SPACE architecture notes)

---

## 1. Candidates Evaluated

| Candidate | Licence | Pin / Ref | Runtime Model | Role |
|---|---|---|---|---|
| **`opensandbox-group/OpenSandbox`** | Apache-2.0 | `release-1.3.0` | Go control plane; Docker locally, Kubernetes at scale; code + browser + desktop sandboxes | **Primary Candidate** |
| **`perplexityai/SPACE`** | Apache-2.0 | `08ad84e4e615` | Rust HTTP/SSE control plane; Firecracker microVMs (Linux KVM) + Kind/K8s warm pools | **Security Comparator / Escalation Path** |
| **`openclaw/crabbox`** | MIT | pinned CI runner | Warm isolated CI build runners | **Restricted: CI Build Offload Only** |

---

## 2. Scored Comparison (PLAN §3.3 D2 Five Criteria)

Scores are `1–5` (higher = better fit for QuantOS v3.0 current footprint: 7.65 GB dev host + single/multi-node OCI Linux). Live microVM latency and Linux kernel escape tests were **not** benchmarked on this Windows dev host (see `spikes/space/NOTES.md` §5).

| Criterion | OpenSandbox (`Apache-2.0`) | SPACE (`Apache-2.0`) | crabbox (`MIT`) | Evidence / Basis |
|---|---|---|---|---|
| **1. Isolation strength** | **4 / 5** — Hardened OCI container (`--read-only`, `--cap-drop=ALL`, `no-new-privileges`, non-root `65534`, `--network=none`, `--pids-limit`, no docker.sock) | **5 / 5** — Dedicated guest kernel per sandbox via Firecracker microVM (KVM) | **3 / 5** — Isolated CI runner, not designed as hostile multi-tenant user sandbox | Shared-kernel container vs hardware-virtualized KVM boundary |
| **2. Operability on QuantOS OCI + local host** | **5 / 5** — Runs on Docker locally and OCI Linux VMs without nested KVM or K8s warm-pool fleet | **2 / 5** — Requires Linux KVM bare-metal/nested-virt + Kubernetes/Kind + snapshot/warm-pool ops | **4 / 5** — Low-friction CI runner offload | Current OCI node lacks guaranteed nested KVM fleet |
| **3. Startup & resource footprint** | **5 / 5** — Sub-second container start, small RAM overhead compatible with low-RAM discipline | **3 / 5** — Fast when warm-pooled, heavier baseline RAM/storage for templates + K8s control plane | **4 / 5** — Warm pool for CI only | Fits 7.65 GB dev + OCI spine memory budget |
| **4. Operational cost** | **5 / 5** — Zero specialized bare-metal requirement; standard OCI VM pricing | **2 / 5** — Bare-metal/KVM instances + K8s ops overhead | **4 / 5** — Offloads laptop builds cleanly | Standard OCI VM vs KVM fleet cost |
| **5. Browser & desktop operator support** | **5 / 5** — Native code, browser, and desktop sandbox profiles matching SPEC §9.3 | **2 / 5** — Compute/command execution focus; no native browser/desktop operator profile | **1 / 5** — CI builds only | Matches Quanty Operator (Phase 5) requirements |
| **Weighted Total** | **24 / 25** | **14 / 25** | **16 / 25 (CI-only)** | |

---

## 3. Formal Verdict

1. **ADOPT `opensandbox-group/OpenSandbox` (Apache-2.0, `release-1.3.0`) as the primary Phase 5 sandbox engine**, strictly behind QuantPlatform's first-party `Sandbox` interface (`spikes/opensandbox/spec.mjs`, SPEC §9.2) so the backend remains replaceable (Doctrine D10).
2. **KEEP `perplexityai/SPACE` (Apache-2.0) as the security comparator & escalation path — DO NOT run by default.** Escalate to SPACE (or Firecracker/gVisor microVM runtime) **only if**:
   - OCI Linux escape testing reproduces a container-boundary weakness on OpenSandbox, OR
   - Multi-tenant enterprise workloads require executing arbitrary untrusted Linux binaries/syscalls demanding a separate guest kernel.
3. **RESTRICT `openclaw/crabbox` (MIT)** strictly to isolated CI build offload, never user-facing code execution.

---

## 4. Mandatory Phase 5 OCI Linux Verification Gates (Before Production Enablement)

Before OpenSandbox serves live user workloads on OCI:
1. Run the escape baseline (`tests/sandbox/opensandbox-baseline.test.mjs`) against the **real Linux OCI Docker daemon** (verifying seccomp profile, `--network=none` packet drop, read-only rootfs write failure, `/proc`/device denial, PID-limit fork-bomb containment, and timeout teardown).
2. Enforce tenant-scoped session attach (`SANDBOX_TENANT_MISMATCH` on cross-tenant attach) and automatic session expiry + artifact hashing.
3. Verify zero host Docker socket exposure inside any guest workload container.
