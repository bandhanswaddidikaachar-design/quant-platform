# SPACE — Read-only Architectural & Security Notes

**Status:** Phase 2 Wave 2B (Agent D2), read-only spike notes. No code vendored, no package installed, no build executed.
**Upstream:** `perplexityai/SPACE`
**License:** Apache-2.0
**Pinned commit (this spike):** `08ad84e4e615`
**Harvest fact source:** `.brain/research/oss-harvest/facts/perplexity.md` (recorded HEAD `474f00c3e4dc`, pushed 2026-12-11)
**Companion:** `docs/security/sandbox-comparison.md` (scored comparison + verdict)

> Everything in §1–§4 is copied or directly derived from the harvest facts and the upstream README/license head. §5 records what was deliberately **not** benchmarked. No latency, throughput, memory or escape-resistance number in this note is a measurement.

---

## 1. What SPACE is (verified facts)

- **Description:** "Sandboxed Platform for Agentic Code Execution: pluggable-runtime sandboxes for running agent and user code in isolation."
- **Language:** Rust (repo language per harvest meta). Applications do **not** embed Rust — they interact over HTTP and server-sent events.
- **License:** Apache-2.0. LICENSE head reads `Copyright 2026 Perplexity AI / Apache License, Version 2.0`.
- **README:** "SPACE (Sandboxed Platform for Agentic Code Execution) is a sandbox platform for running code in isolated Firecracker microVMs."
- **Lifecycle model:** a **template** supplies the starting environment; a **sandbox** is an instance with its own VM and writable filesystem; work runs in **command sessions** attached to the sandbox; the sandbox can be **kept, paused, or suspended** and woken later, then **deleted**.
- **API surface:** HTTP + server-sent events; generated reference at `/openapi-m1.json` (plus incubating `/openapi.json`). Lifecycle changes are asynchronous — the API returns an operation ID to poll; command output uses a separate data-plane connection.
- **Operational story from the README:** deploy in a local **Kind** cluster; **warm pools** on Kubernetes let creates skip a cold boot; **base snapshots** restore sandboxes from a snapshot on a single node (optionally with a node warm pool).

## 2. Isolation model

- **Per-sandbox guest VM:** each sandbox is "an instance of that environment with its own VM and writable filesystem"; multiple containers/processes can run inside one sandbox VM.
- **Hardware-virtualization boundary:** the isolation class is a Firecracker microVM (KVM), i.e. a separate guest kernel per sandbox — stronger than a shared-kernel container boundary (namespaces + cgroups + seccomp alone).
- **KVM requirement:** Firecracker is a KVM-based virtual machine monitor, so running the microVM runtime requires a **Linux host with KVM** (bare-metal, or a host with virtualization/nested virtualization exposed). This is inherent to Firecracker, not a SPACE-specific assertion.
- **Consequence for QuantOS:** the microVM path **cannot** run on the Windows 7.65 GB dev laptop; it needs a Linux KVM-capable host (e.g. an OCI Linux VM where nested virtualization is available).

## 3. Operability

- **Heavier than `docker run`:** Kubernetes (Kind locally), templates, warm pools, base snapshots, image/rootfs management, and an async operation + data-plane streaming model all add moving parts.
- **Compute-only focus:** the README and harvest facts describe running code/commands. No built-in browser or desktop operator surface is described (contrast OpenSandbox, which advertises browser/desktop sandboxes).
- **Language-agnostic integration:** because apps speak HTTP/SSE, integration does not require a Rust toolchain in the consumer.

## 4. Why SPACE is a security comparator, not the default runtime

- It buys a **superset isolation class** (microVM) at the cost of a **KVM fleet + Kubernetes + snapshot/warm-pool machinery**.
- It should be run by default **only if it beats OpenSandbox on a measured, pre-registered criterion** that justifies that operational cost — for example a concrete OCI Linux escape result, or an untrusted multi-tenant threat model that executes **arbitrary kernel syscalls** and therefore needs a per-sandbox kernel.
- Until such a measurement exists, treat SPACE as the **escalation path**, not a runtime dependency.

## 5. Explicitly NOT live-benchmarked on this host

Not run or measured on the Windows 7.65 GB laptop:

- Firecracker **cold/warm boot latency** and per-sandbox **memory footprint**.
- **KVM/host-kernel escape resistance** (kernel-exploit PoC against the host kernel) and seccomp/network-namespace escape tests.
- **Warm-pool / snapshot restore** time.
- **Multi-tenant isolation** behaviour under concurrent load.

Reason: Firecracker requires Linux KVM; live microVM latency and escape tests belong on **OCI Linux runners** (with nested virtualization where available), not a Windows dev laptop. Any future SPACE score must come from that environment, not from this note.

## 6. Controls to verify before any adoption

The same mandatory controls apply to SPACE as to any QuantSandbox engine (SPEC §9.2): no host Docker socket; non-root; read-only root filesystem; writable mount only for the workspace; network `none` by default; CPU/memory/PID/time caps; per-command audit; teardown on timeout; no secrets in environment (short-lived injected tokens only). These are **Phase 5 verification gates**, not claims about current SPACE behaviour.
