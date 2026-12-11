#!/usr/bin/env bash
# Remote deployment script for the Expense Tracker EC2 instance.
#
# This script is streamed over SSH by the Jenkinsfile. It deploys the exact
# commit that CI tested, preserves ignored files such as .env and TLS material,
# reuses valid installed dependencies when the manifests are unchanged, installs
# changed dependencies in a staging directory with CPU-only, memory-bounded
# settings, restarts the existing PM2 process, checks HTTPS readiness with
# bounded retries, and rolls back to the previous revision on failure.

set -Eeuo pipefail

usage() {
  echo "Usage: remote-deploy.sh <commit-sha> <app-dir> <pm2-app-name> <health-url>" >&2
}

if [ "$#" -ne 4 ]; then
  usage
  exit 2
fi

COMMIT="$1"
APP_DIR="$2"
PM2_APP="$3"
HEALTH_URL="$4"

# Resource limits for dependency installation on small EC2 instances. The
# defaults target the t3.micro host and the CPU-only recovery procedure.
MIN_FREE_DISK_KB="${DEPLOY_MIN_FREE_DISK_KB:-1048576}"        # 1 GiB
MIN_AVAILABLE_MEM_KB="${DEPLOY_MIN_AVAILABLE_MEM_KB:-524288}" # 512 MiB (RAM + swap)
NPM_MAX_OLD_SPACE_MB="${DEPLOY_NPM_MAX_OLD_SPACE_MB:-384}"
NPM_MAX_SOCKETS="${DEPLOY_NPM_MAX_SOCKETS:-2}"

if ! [[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Refusing to deploy: commit must be a full 40-character lowercase SHA." >&2
  exit 2
fi

if ! [[ "$HEALTH_URL" =~ ^https:// ]]; then
  echo "Refusing to deploy: health URL must use HTTPS." >&2
  exit 2
fi

if [ ! -d "$APP_DIR" ]; then
  echo "Refusing to deploy: app directory not found: $APP_DIR" >&2
  exit 2
fi

for command_name in git npm pm2 curl awk df du; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Refusing to deploy: required command '$command_name' is not on PATH." >&2
    exit 2
  fi
done

cd "$APP_DIR"

if [ ! -f .env ]; then
  echo "Refusing to deploy: $APP_DIR/.env is missing. It is preserved by design and must exist." >&2
  exit 2
fi

git update-index -q --refresh
if ! git diff-index --quiet HEAD --; then
  echo "Refusing to deploy: tracked files have local changes. Commit or revert them first." >&2
  exit 1
fi

if ! pm2 describe "$PM2_APP" >/dev/null 2>&1; then
  echo "Refusing to deploy: PM2 process '$PM2_APP' does not exist. This pipeline only restarts an existing process." >&2
  exit 1
fi

PREVIOUS_COMMIT="$(git rev-parse HEAD)"
echo "Previous revision: $PREVIOUS_COMMIT"
echo "Target revision:   $COMMIT"

git fetch --prune origin master

if ! git cat-file -e "$COMMIT^{commit}" 2>/dev/null; then
  echo "Refusing to deploy: commit $COMMIT is not present after fetching origin/master." >&2
  exit 1
fi

if ! git merge-base --is-ancestor "$COMMIT" origin/master; then
  echo "Refusing to deploy: commit $COMMIT is not reachable from origin/master." >&2
  exit 1
fi

if ! git cat-file -e "$COMMIT:package-lock.json" 2>/dev/null; then
  echo "Refusing to deploy: package-lock.json is missing at $COMMIT." >&2
  exit 1
fi

# Deployment-owned paths. Nothing outside these paths is created or removed.
DEPLOY_TMP="$APP_DIR/.deploy-tmp"
STAGING_DIR="$DEPLOY_TMP/node_modules.staging"
BACKUP_DIR="$DEPLOY_TMP/node_modules.previous"
LOG_FILE="$DEPLOY_TMP/npm-install.log"

if [ -e "$DEPLOY_TMP" ]; then
  echo "Refusing to deploy: stale deployment workspace $DEPLOY_TMP exists. Inspect it and remove it manually." >&2
  exit 1
fi

DEPENDENCIES_REUSED=0
DEPENDENCIES_INSTALLED=0
DEPLOY_MUTATION_STARTED=0
LIVE_DEPS_REPLACED=0

cleanup_staging() {
  rm -rf -- "$STAGING_DIR" 2>/dev/null || true
}

cleanup_all_temps() {
  rm -rf -- "$STAGING_DIR" 2>/dev/null || true
  rm -f -- "$LOG_FILE" 2>/dev/null || true
  rmdir -- "$DEPLOY_TMP" 2>/dev/null || true
}

free_disk_kb() {
  df -Pk "$APP_DIR" | awk 'NR==2 {print $4}'
}

available_mem_kb() {
  if [ -r /proc/meminfo ]; then
    awk '/^MemAvailable:/ {available=$2} /^SwapFree:/ {available+=$2} END {print available + 0}' /proc/meminfo
  else
    echo 0
  fi
}

required_free_disk_kb() {
  local required="$MIN_FREE_DISK_KB"
  local current_kb
  local projected_kb

  if [ -d node_modules ]; then
    current_kb="$(du -sk node_modules | awk '{print $1}')"
    # Keep the previous directory while the new one is staged, plus headroom.
    projected_kb=$((current_kb * 2 + 262144))
    if [ "$projected_kb" -gt "$required" ]; then
      required="$projected_kb"
    fi
  fi

  printf '%s\n' "$required"
}

check_install_resources() {
  local free_kb
  local available_kb
  local required_kb

  free_kb="$(free_disk_kb)"
  available_kb="$(available_mem_kb)"
  required_kb="$(required_free_disk_kb)"

  echo "Dependency install resource check: ${available_kb} KiB available memory (RAM+swap), ${free_kb} KiB free disk; minimum ${MIN_AVAILABLE_MEM_KB} KiB memory and ${required_kb} KiB disk."

  if [ "${available_kb:-0}" -lt "$MIN_AVAILABLE_MEM_KB" ]; then
    echo "Refusing to deploy: insufficient available memory for a safe dependency install." >&2
    return 1
  fi

  if [ "${free_kb:-0}" -lt "$required_kb" ]; then
    echo "Refusing to deploy: insufficient free disk for a safe staged dependency install." >&2
    return 1
  fi

  return 0
}

live_dependencies_valid() {
  [ -d node_modules ] || return 1
  npm ls --omit=dev --depth=0 >/dev/null 2>&1
}

prepare_staging() {
  mkdir -p "$STAGING_DIR"
  # Stage the target manifests without checking out the target into the live
  # working tree.
  git show "$COMMIT:package.json" >"$STAGING_DIR/package.json"
  git show "$COMMIT:package-lock.json" >"$STAGING_DIR/package-lock.json"
}

install_staged_dependencies() {
  echo "Installing production dependencies in staging with CPU-only settings..."
  if (
    cd "$STAGING_DIR"
    ONNXRUNTIME_NODE_INSTALL=skip \
      NODE_OPTIONS="--max-old-space-size=${NPM_MAX_OLD_SPACE_MB}" \
      npm ci --omit=dev --no-audit --no-fund --maxsockets="${NPM_MAX_SOCKETS}" \
        >"$LOG_FILE" 2>&1
  ); then
    return 0
  fi

  echo "Staged dependency installation failed. The live release was not modified." >&2
  return 1
}

backup_live_dependencies() {
  if [ -d node_modules ]; then
    echo "Preserving current production dependencies at $BACKUP_DIR..."
    if ! mv -- node_modules "$BACKUP_DIR"; then
      echo "Refusing to continue: could not preserve the current dependencies." >&2
      return 1
    fi
  fi
}

activate_staged_dependencies() {
  if [ ! -d "$STAGING_DIR/node_modules" ]; then
    echo "Refusing to continue: staged dependencies are missing." >&2
    return 1
  fi

  if ! mv -- "$STAGING_DIR/node_modules" node_modules; then
    echo "Refusing to continue: could not activate staged dependencies." >&2
    return 1
  fi

  LIVE_DEPS_REPLACED=1
  cleanup_staging
}

health_check() {
  local attempt=1
  local max_attempts=12
  local delay_seconds=5
  local http_code

  while [ "$attempt" -le "$max_attempts" ]; do
    # Certificate verification stays enabled: curl validates the TLS chain and
    # hostname by default. Only an exact HTTP 200 is accepted.
    http_code="$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$HEALTH_URL")" || true

    if [ "$http_code" = "200" ]; then
      echo "HTTPS readiness check passed on attempt $attempt (HTTP 200)."
      return 0
    fi

    echo "HTTPS readiness check failed on attempt $attempt/$max_attempts (HTTP ${http_code:-no response}); retrying in ${delay_seconds}s..." >&2
    attempt=$((attempt + 1))
    if [ "$attempt" -le "$max_attempts" ]; then
      sleep "$delay_seconds"
    fi
  done

  return 1
}

rollback() {
  local exit_code="${1:-$?}"
  local rollback_failed=0
  trap - ERR INT TERM
  set +e

  echo "Deployment failed (exit $exit_code). Rolling back to $PREVIOUS_COMMIT..." >&2

  if [ "$DEPLOY_MUTATION_STARTED" -ne 1 ]; then
    echo "No live application changes were made; nothing to roll back." >&2
    cleanup_all_temps
    exit "$exit_code"
  fi

  if ! git -c advice.detachedHead=false checkout --detach "$PREVIOUS_COMMIT"; then
    echo "Rollback failed: could not check out $PREVIOUS_COMMIT. Manual attention is required." >&2
    exit "$exit_code"
  fi

  if [ -d "$BACKUP_DIR" ]; then
    rm -rf -- node_modules
    if mv -- "$BACKUP_DIR" node_modules; then
      echo "Rollback restored preserved production dependencies for $PREVIOUS_COMMIT." >&2
    else
      echo "Rollback failed: could not restore preserved production dependencies." >&2
      rollback_failed=1
    fi
  elif [ "$LIVE_DEPS_REPLACED" -eq 1 ]; then
    rm -rf -- node_modules
    echo "Rollback removed staged dependencies because $PREVIOUS_COMMIT had none installed." >&2
  fi

  if pm2 restart "$PM2_APP"; then
    echo "Rollback PM2 restart completed for $PM2_APP." >&2
  else
    echo "Rollback failed: PM2 restart did not complete for $PM2_APP." >&2
    rollback_failed=1
  fi

  if health_check; then
    echo "Rollback HTTPS readiness check passed for $PREVIOUS_COMMIT (HTTP 200)." >&2
  else
    echo "Rollback failed: HTTPS readiness check did not pass for $PREVIOUS_COMMIT." >&2
    rollback_failed=1
  fi

  if [ "$rollback_failed" -eq 0 ]; then
    cleanup_all_temps
    echo "Rollback verified: $PREVIOUS_COMMIT is running with its preserved dependencies, PM2 restarted, and the HTTPS check passed (HTTP 200)." >&2
  else
    echo "Rollback incomplete: $PREVIOUS_COMMIT was checked out, but one or more rollback steps failed. Manual attention is required." >&2
    cleanup_staging
  fi

  exit "$exit_code"
}

abort_deploy() {
  local exit_code="${1:-$?}"
  trap - ERR INT TERM
  set +e

  echo "Deployment aborted (exit $exit_code). The live application was not modified." >&2
  cleanup_all_temps
  exit "$exit_code"
}

on_interrupt() {
  echo "Deployment interrupted." >&2
  if [ "$DEPLOY_MUTATION_STARTED" -eq 1 ]; then
    rollback 130
  else
    abort_deploy 130
  fi
}

if git diff --quiet "$PREVIOUS_COMMIT" "$COMMIT" -- package.json package-lock.json; then
  echo "Dependency manifests are unchanged between $PREVIOUS_COMMIT and $COMMIT."
  DEPS_CHANGED=0
else
  echo "Dependency manifests changed between $PREVIOUS_COMMIT and $COMMIT."
  DEPS_CHANGED=1
fi

if [ "$DEPS_CHANGED" -eq 0 ] && live_dependencies_valid; then
  DEPENDENCIES_REUSED=1
  echo "Installed production dependencies are valid; reusing node_modules."
else
  if [ "$DEPS_CHANGED" -eq 0 ]; then
    echo "Installed production dependencies failed validation; a staged install is required."
  fi

  if ! check_install_resources; then
    echo "Deployment aborted before modifying the live release." >&2
    exit 1
  fi

  trap 'abort_deploy $?' ERR
  trap 'on_interrupt' INT TERM

  prepare_staging
  if ! install_staged_dependencies; then
    abort_deploy 1
  fi

  DEPENDENCIES_INSTALLED=1
  echo "Staged production dependency installation passed."
fi

DEPLOY_MUTATION_STARTED=1
trap 'rollback $?' ERR
trap 'on_interrupt' INT TERM

echo "Checking out exact tested commit $COMMIT..."
git -c advice.detachedHead=false checkout --detach "$COMMIT"

if [ "$DEPENDENCIES_INSTALLED" -eq 1 ]; then
  backup_live_dependencies
  activate_staged_dependencies
else
  echo "Reusing installed production dependencies; npm ci was not run."
fi

echo "Restarting existing PM2 process '$PM2_APP'..."
pm2 restart "$PM2_APP"

echo "Waiting for HTTPS readiness at $HEALTH_URL..."
if ! health_check; then
  echo "HTTPS readiness check failed after bounded retries." >&2
  false
fi

trap - ERR INT TERM

if [ -d "$BACKUP_DIR" ]; then
  if rm -rf -- "$BACKUP_DIR"; then
    echo "HTTPS readiness passed; removed preserved previous dependencies."
  else
    echo "HTTPS readiness passed, but the preserved dependency directory could not be removed. Manual cleanup is required." >&2
  fi
fi
cleanup_all_temps

if [ "$DEPENDENCIES_REUSED" -eq 1 ]; then
  echo "Deployment of $COMMIT completed successfully (dependencies: reused)."
else
  echo "Deployment of $COMMIT completed successfully (dependencies: installed in staging)."
fi
