#!/usr/bin/env bash
# Remote deployment script for the Expense Tracker EC2 instance.
#
# This script is streamed over SSH by the Jenkinsfile. It deploys the exact
# commit that CI tested, preserves ignored files such as .env and TLS material,
# restarts the existing PM2 process, checks HTTPS readiness with bounded
# retries, and rolls back to the previous revision on failure.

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

for command_name in git npm pm2 curl; do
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

  if ! git -c advice.detachedHead=false checkout --detach "$PREVIOUS_COMMIT"; then
    echo "Rollback failed: could not check out $PREVIOUS_COMMIT. Manual attention is required." >&2
    exit "$exit_code"
  fi

  if npm ci --omit=dev --no-audit --no-fund; then
    echo "Rollback dependency install completed for $PREVIOUS_COMMIT." >&2
  else
    echo "Rollback failed: npm ci did not complete for $PREVIOUS_COMMIT." >&2
    rollback_failed=1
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
    echo "Rollback verified: $PREVIOUS_COMMIT is running with dependencies installed, PM2 restarted, and the HTTPS check passed (HTTP 200)." >&2
  else
    echo "Rollback incomplete: $PREVIOUS_COMMIT was checked out, but one or more rollback steps failed. Manual attention is required." >&2
  fi

  exit "$exit_code"
}

on_interrupt() {
  echo "Deployment interrupted." >&2
  rollback 130
}

trap rollback ERR
trap on_interrupt INT TERM

echo "Checking out exact tested commit $COMMIT..."
git -c advice.detachedHead=false checkout --detach "$COMMIT"

echo "Installing production dependencies with npm ci..."
npm ci --omit=dev --no-audit --no-fund

echo "Restarting existing PM2 process '$PM2_APP'..."
pm2 restart "$PM2_APP"

echo "Waiting for HTTPS readiness at $HEALTH_URL..."
if ! health_check; then
  echo "HTTPS readiness check failed after bounded retries." >&2
  false
fi

trap - ERR INT TERM
echo "Deployment of $COMMIT completed successfully."
