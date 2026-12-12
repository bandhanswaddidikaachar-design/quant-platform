// ============================================================================
// QuantOS v3.0 — QuantMCP Connector Gateway (public surface)
// ============================================================================
//
// SPEC §4.9 / PLAN §3.2 C1: a dependency-free, SSRF-guarded, QuantID-scoped
// MCP connector gateway with pluggable record/replay transport, behind the
// replaceable first-party `ToolGateway` interface.

export * from './types.js';
export * from './ssrf-guard.js';
export * from './token-vault.js';
export * from './gateway.js';
export * from './server.js';
