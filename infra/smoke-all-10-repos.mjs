#!/usr/bin/env node
/**
 * QuantOS v3.0 — Legacy Entrypoint Wrapper -> Active 7 Standalone Repos Smoke
 *
 * Historical 10-repo services (`quant-cloud`, `quant-pim`, `quant-drive`,
 * `quant-chat`, `quant-social`) were archived (ADR-030) and `quant-studio`
 * was superseded by `quant-cooks` (ADR-028).
 *
 * This entrypoint delegates to `infra/smoke-active-repos.mjs` to validate the
 * REAL 7 active standalone repos (`quant-mail`, `quant-ai`, `quant-platform`,
 * `quant-zing`, `quantgit`, `quant-dev`, `quant-cooks`).
 */

import { runActiveReposSmoke } from './smoke-active-repos.mjs';

function parseArgs(argv) {
  const opts = {
    root: undefined,
    requirePlatformHttp: false,
    requireAllLocal: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--root' && argv[i + 1]) {
      opts.root = argv[++i];
    } else if (a.startsWith('--root=')) {
      opts.root = a.slice('--root='.length);
    } else if (a === '--require-platform-http') {
      opts.requirePlatformHttp = true;
    } else if (a === '--require-all-local') {
      opts.requireAllLocal = true;
    }
  }
  return opts;
}

console.log(
  '[notice] infra/smoke-all-10-repos.mjs -> delegating to infra/smoke-active-repos.mjs (7 active standalone repos)',
);

runActiveReposSmoke(parseArgs(process.argv.slice(2))).catch((err) => {
  console.error('ACTIVE REPOS SMOKE FAILED:', err?.message || err);
  process.exit(1);
});
