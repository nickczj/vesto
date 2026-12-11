#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

COMPOSE_FILE="${COMPOSE_FILE:-${SCRIPT_DIR}/docker-compose.nas.yml}"
ENV_FILE="${ENV_FILE:-${PROJECT_ROOT}/.env}"
COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-vesto-v2}"
APP_SERVICE_NAME="${APP_SERVICE_NAME:-vesto-v2}"
BACKUP_SERVICE_NAME="${BACKUP_SERVICE_NAME:-backup}"
SNAPSHOT_SERVICE_NAME="${SNAPSHOT_SERVICE_NAME:-snapshot}"
OFFSITE_SERVICE_NAME="${OFFSITE_SERVICE_NAME:-offsite}"
APP_HEALTH_HOST="${APP_HEALTH_HOST:-127.0.0.1}"
APP_HEALTH_PATH="${APP_HEALTH_PATH:-/api/healthz}"
APP_HEALTH_TIMEOUT_SECONDS="${APP_HEALTH_TIMEOUT_SECONDS:-120}"
SHARED_DOCKER_NETWORK="${SHARED_DOCKER_NETWORK:-vesto-shared}"

required_env_vars=(
  GHCR_USERNAME
  GHCR_TOKEN
  IMAGE_REPO
  IMAGE_TAG
)

for key in "${required_env_vars[@]}"; do
  if [[ -z "${!key:-}" ]]; then
    echo "Missing required env var: ${key}" >&2
    exit 1
  fi
done

if [[ ! -f "${COMPOSE_FILE}" ]]; then
  echo "Compose file not found: ${COMPOSE_FILE}" >&2
  exit 1
fi

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "Environment file not found: ${ENV_FILE}" >&2
  exit 1
fi

# The off-site service is optional in behaviour but required in shape: compose
# refuses to parse a missing env_file, and a missing bind-mount source becomes a
# directory. Create both empty and 0600 so a fresh host can deploy; the job
# idles until the operator fills them in (see RUNBOOK "Off-site backup").
OFFSITE_ENV_FILE="${OFFSITE_ENV_FILE:-${PROJECT_ROOT}/.env.offsite}"
OFFSITE_PASSWORD_FILE="${OFFSITE_PASSWORD_FILE:-${SCRIPT_DIR}/restic-password}"
for optional_file in "${OFFSITE_ENV_FILE}" "${OFFSITE_PASSWORD_FILE}"; do
  if [[ ! -f "${optional_file}" ]]; then
    install -m 600 /dev/null "${optional_file}"
  fi
done

read_env_value() {
  local key="$1"
  awk -F= -v k="$key" '$1 == k {print substr($0, index($0, "=") + 1)}' "${ENV_FILE}" | tail -n1
}

APP_PORT="${APP_PORT:-$(read_env_value APP_PORT)}"
APP_PORT="${APP_PORT:-43000}"

if ! [[ "${APP_PORT}" =~ ^[0-9]+$ ]]; then
  echo "APP_PORT must be a numeric port. Received: ${APP_PORT}" >&2
  exit 1
fi

# Fail before touching the running stack: the app refuses to serve in
# production without credentials (healthz stays public for this check).
if [[ -z "$(read_env_value NUXT_AUTH_PASSWORD)" ]] || [[ "$(read_env_value NUXT_AUTH_PASSWORD)" == "change_me" ]]; then
  echo "NUXT_AUTH_PASSWORD must be set to a real value in ${ENV_FILE} before deploying." >&2
  echo "Add NUXT_AUTH_USER and NUXT_AUTH_PASSWORD, then re-run." >&2
  exit 1
fi

# The sign-in session cookie is sealed with a key Nuxt derives from
# NUXT_APP_SECRET; without 32+ characters the app answers 503 to everything but
# healthz. Only the length is checked, so the value is never printed.
app_secret="$(read_env_value NUXT_APP_SECRET)"
app_secret="${app_secret#\"}"
app_secret="${app_secret%\"}"
if [[ ${#app_secret} -lt 32 ]]; then
  echo "NUXT_APP_SECRET must be set to 32 or more random characters in ${ENV_FILE} before deploying." >&2
  echo "Generate one with: openssl rand -base64 32" >&2
  if [[ -n "$(read_env_value NUXT_SESSION_PASSWORD)" ]]; then
    echo "NUXT_SESSION_PASSWORD is not read: nuxt-auth-utils 0.6 derives the session key from NUXT_APP_SECRET. Rename it." >&2
  fi
  exit 1
fi
unset app_secret

if [[ -n "$(read_env_value NUXT_SESSION_PASSWORD)" ]]; then
  echo "Note: NUXT_SESSION_PASSWORD in ${ENV_FILE} is not read; NUXT_APP_SECRET seals sessions. It can be removed." >&2
fi

HEALTH_URL="http://${APP_HEALTH_HOST}:${APP_PORT}${APP_HEALTH_PATH}"

COMPOSE_CMD=(
  docker compose
  --project-name "${COMPOSE_PROJECT_NAME}"
  --env-file "${ENV_FILE}"
  -f "${COMPOSE_FILE}"
)

ensure_shared_network() {
  if docker network inspect "${SHARED_DOCKER_NETWORK}" >/dev/null 2>&1; then
    echo "Shared network ${SHARED_DOCKER_NETWORK} already exists."
    return 0
  fi

  echo "Creating shared network ${SHARED_DOCKER_NETWORK}..."
  docker network create "${SHARED_DOCKER_NETWORK}" >/dev/null
}

ensure_shared_network

previous_tag=""
previous_container_id="$("${COMPOSE_CMD[@]}" ps -q "${APP_SERVICE_NAME}" || true)"
if [[ -n "${previous_container_id}" ]]; then
  previous_image="$(docker inspect --format '{{.Config.Image}}' "${previous_container_id}" 2>/dev/null || true)"
  if [[ "${previous_image}" == "${IMAGE_REPO}:"* ]]; then
    previous_tag="${previous_image#${IMAGE_REPO}:}"
  fi
fi

rollback() {
  if [[ -z "${previous_tag}" ]]; then
    echo "Rollback skipped: previous image tag not detected." >&2
    return 1
  fi

  echo "Rolling back ${APP_SERVICE_NAME} to tag ${previous_tag}"
  # Leave the sidecars on the newer image: an older app image may not contain
  # their scripts or endpoints at all. A newer snapshot sidecar only logs
  # retryable failures against the older app until the next successful deploy;
  # it cannot affect the app or the data.
  IMAGE_TAG="${previous_tag}" "${COMPOSE_CMD[@]}" up -d "${APP_SERVICE_NAME}"
  if ! wait_for_health; then
    echo "Rollback failed health check at ${HEALTH_URL}" >&2
    return 1
  fi
  echo "Rollback completed successfully."
  return 0
}

print_diagnostics() {
  echo "Deployment diagnostics (service state + recent logs):" >&2
  "${COMPOSE_CMD[@]}" ps >&2 || true
  "${COMPOSE_CMD[@]}" logs --no-color --tail=200 "${APP_SERVICE_NAME}" >&2 || true
  "${COMPOSE_CMD[@]}" logs --no-color --tail=50 "${BACKUP_SERVICE_NAME}" >&2 || true
  "${COMPOSE_CMD[@]}" logs --no-color --tail=50 "${SNAPSHOT_SERVICE_NAME}" >&2 || true
  "${COMPOSE_CMD[@]}" logs --no-color --tail=50 "${OFFSITE_SERVICE_NAME}" >&2 || true
}

wait_for_health() {
  local deadline
  deadline=$((SECONDS + APP_HEALTH_TIMEOUT_SECONDS))

  while (( SECONDS < deadline )); do
    if curl -fsS --max-time 2 "${HEALTH_URL}" >/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}

echo "Logging in to GHCR..."
printf '%s' "${GHCR_TOKEN}" | docker login ghcr.io -u "${GHCR_USERNAME}" --password-stdin

mkdir -p "${PROJECT_ROOT}/data" "${PROJECT_ROOT}/backups"

echo "Deploying image ${IMAGE_REPO}:${IMAGE_TAG}"

echo "Pulling images..."
IMAGE_TAG="${IMAGE_TAG}" "${COMPOSE_CMD[@]}" pull "${APP_SERVICE_NAME}"

echo "Starting ${APP_SERVICE_NAME}..."
IMAGE_TAG="${IMAGE_TAG}" "${COMPOSE_CMD[@]}" up -d "${APP_SERVICE_NAME}" "${BACKUP_SERVICE_NAME}" "${SNAPSHOT_SERVICE_NAME}" "${OFFSITE_SERVICE_NAME}"

echo "Waiting for health endpoint: ${HEALTH_URL}"
if ! wait_for_health; then
  echo "Health check failed for image ${IMAGE_REPO}:${IMAGE_TAG}" >&2
  print_diagnostics
  rollback || true
  exit 1
fi

echo "Deployment successful for image ${IMAGE_REPO}:${IMAGE_TAG}"
