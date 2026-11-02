#!/usr/bin/env bash
# Starts the throwaway repository-test PostgreSQL (container interview-pg-test,
# host port 127.0.0.1:55432) and applies docker/init-db to it.
# Never touches interview-postgres / port 5432. Windows users: use
# `npm run pg:up` in api-gateway (same steps, no bash).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT/api-gateway"
docker compose -f test/pg/docker-compose.pg-test.yml up -d --wait
node test/pg/apply-schema.mjs
