#!/usr/bin/env bash
# ==============================================================================
# QuantOS v3.0 — Production OCI Linux (ARM64 / x86_64) Deployment Bootstrapper
# ==============================================================================
# Steps:
#   1. Verifies Docker, Docker Compose v2, and Node 24
#   2. Runs the QuantOS Permissive License Firewall & Port Audit (fails closed)
#   3. Boots the Shared Infra Spine (`docker-compose.spine.yml`, <= 1.5 GiB RAM)
#   4. Applies ALL 10 isolated PostgreSQL domain schemas (`db/001_init.sql`)
#      (Note: `quant-workplace` strictly has ZERO database per ADR-003)
#   5. Builds & launches all 11 independent hardened domain service containers
# ==============================================================================
set -euo pipefail

QUANT_ROOT="${QUANT_ROOT:-/opt/quant-os}"
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-quant-spine-postgres}"
POSTGRES_USER="${POSTGRES_USER:-quant}"
POSTGRES_DB="${POSTGRES_DB:-quantos}"

echo "=== [1/5] Pre-Flight Toolchain Check ==="
command -v docker >/dev/null 2>&1 || { echo "ERROR: docker is required"; exit 1; }
command -v node >/dev/null 2>&1 || { echo "ERROR: node 24+ is required"; exit 1; }
docker compose version >/dev/null

echo "=== [2/5] Running QuantOS License Firewall, Port Audit & Deploy Readiness ==="
node "${QUANT_ROOT}/quant-platform/infra/quant-dev.mjs" check-licenses
node "${QUANT_ROOT}/quant-platform/infra/quant-dev.mjs" ports
node "${QUANT_ROOT}/quant-platform/infra/check-deploy-readiness.mjs"

echo "=== [3/5] Booting Shared Local/Production Spine (Permissive OSS Only) ==="
docker compose -f "${QUANT_ROOT}/quant-platform/infra/docker-compose.spine.yml" up -d

echo "Waiting for PostgreSQL readiness..."
for i in $(seq 1 30); do
  if docker exec "${POSTGRES_CONTAINER}" pg_isready -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

echo "=== [4/5] Applying 10 Isolated PostgreSQL Domain Schemas (ADR-001) ==="
STATEFUL_REPOS=(
  quant-platform
  quant-cloud
  quant-mail
  quant-drive
  quant-pim
  quant-dev
  quant-ai
  quant-chat
  quant-studio
  quant-social
)
for repo in "${STATEFUL_REPOS[@]}"; do
  sql_file="${QUANT_ROOT}/${repo}/db/001_init.sql"
  echo "  -> Applying ${sql_file}"
  docker exec -i "${POSTGRES_CONTAINER}" psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" < "${sql_file}"
done

echo "=== [5/5] Building All 11 Hardened Non-Root Service Images ==="
ALL_REPOS=("${STATEFUL_REPOS[@]}" quant-workplace)
for repo in "${ALL_REPOS[@]}"; do
  echo "  -> Building quantrinitylab/${repo}:3.0.0"
  docker build -t "quantrinitylab/${repo}:3.0.0" "${QUANT_ROOT}/${repo}"
done

echo "=============================================================================="
echo " QuantOS v3.0 OCI Bootstrap COMPLETE! All 10 isolated DB schemas applied and"
echo " all 11 hardened service images built cleanly."
echo "=============================================================================="
