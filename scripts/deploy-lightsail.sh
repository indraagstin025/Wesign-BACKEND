#!/usr/bin/env bash
set -euo pipefail

# Skrip deploy All-in-One WeSign untuk AWS Lightsail (Ubuntu + Docker Compose)
# Prasyarat:
#   - Repo Backend & Frontend berada sejajar di /srv/wesign/
#   - File .env sudah dibuat dari .env.example & diisi secret produksi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
FRONTEND_DIR="${FRONTEND_DIR:-$(cd "${BACKEND_DIR}/.." && pwd)/WeSign_Frontend-version2}"
COMPOSE_FILE="${BACKEND_DIR}/docker-compose.prod.yml"

cd "${BACKEND_DIR}"

if [[ ! -f "${BACKEND_DIR}/.env" ]]; then
  echo "ERROR: File .env belum ada di ${BACKEND_DIR}/.env"
  echo "Jalankan: cp .env.example .env && chmod 600 .env && nano .env"
  exit 1
fi

set -a
# shellcheck disable=SC1091
source "${BACKEND_DIR}/.env"
set +a

if [[ -z "${APP_DOMAIN:-}" ]]; then
  echo "ERROR: APP_DOMAIN belum diisi di .env"
  exit 1
fi

echo "==> 1/5 Build Frontend statis (VITE_API_URL=/api)..."
if [[ -d "${FRONTEND_DIR}" ]]; then
  docker run --rm \
    -v "${FRONTEND_DIR}:/app" \
    -w /app \
    -e VITE_API_URL=/api \
    -e NODE_OPTIONS="--max-old-space-size=1024" \
    node:24-alpine \
    sh -c "npm ci && npm run build"
else
  echo "WARN: Direktori Frontend ${FRONTEND_DIR} tidak ditemukan — melewati build Frontend."
fi

echo "==> 2/5 Build production Backend image..."
docker compose -f "${COMPOSE_FILE}" build api

echo "==> 3/5 Menyalakan PostgreSQL & Redis..."
docker compose -f "${COMPOSE_FILE}" up -d db redis

echo "==> Menunggu PostgreSQL siap..."
for _ in $(seq 1 30); do
  if docker compose -f "${COMPOSE_FILE}" exec -T db pg_isready -U "${POSTGRES_USER:-wesign}" -d "${POSTGRES_DB:-wesign_prod}" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

echo "==> 4/5 Menjalankan Prisma migrate deploy (prisma@6.19.3)..."
NETWORK_NAME="$(docker compose -f "${COMPOSE_FILE}" ps -q db | xargs -r docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}')"
docker run --rm \
  --network "${NETWORK_NAME}" \
  --env-file "${BACKEND_DIR}/.env" \
  -v "${BACKEND_DIR}/prisma:/app/prisma:ro" \
  -w /app \
  node:24-bookworm-slim \
  npx --yes prisma@6.19.3 migrate deploy

echo "==> 5/5 Menyalakan API, Signing Worker, & Caddy Auto-HTTPS..."
docker compose -f "${COMPOSE_FILE}" up -d --remove-orphans

echo "==> Status container:"
docker compose -f "${COMPOSE_FILE}" ps

echo "==> Verifikasi readiness internal API:"
sleep 3
docker compose -f "${COMPOSE_FILE}" exec -T api node -e \
  "fetch('http://127.0.0.1:3000/api/health/ready').then(async r => { console.log(r.status, await r.text()); process.exit(r.ok ? 0 : 1); })"

echo "==> Selesai! Aplikasi siap di https://${APP_DOMAIN}"
