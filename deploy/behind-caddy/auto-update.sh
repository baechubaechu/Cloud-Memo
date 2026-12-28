#!/usr/bin/env bash
# Follow a branch of a public GitHub repository and deploy it here (behind-caddy profile).
#
# Run by a systemd timer every minute (install-auto-update.sh). Each run:
#   1. asks GitHub which commit the branch points at; nothing to do if it is the one running here
#   2. deploys only if every CI check of that commit passed (waits while they run)
#   3. takes a backup first when the commit brings database migrations
#   4. downloads the code, rebuilds and restarts; if the app does not answer afterwards,
#      puts the previous code and images back
# The server only reads from GitHub; no key or token is stored anywhere.
#
# Settings (deploy/behind-caddy/.env):  AUTO_UPDATE_REPO=owner/name   AUTO_UPDATE_BRANCH=release
set -euo pipefail

APP_DIR=${APP_DIR:-/opt/cloud-memo}
ENV_FILE="$APP_DIR/deploy/behind-caddy/.env"
setting() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true; }
DATA_DIR=$(setting DATA_DIR)
REPO=$(setting AUTO_UPDATE_REPO)
BRANCH=$(setting AUTO_UPDATE_BRANCH); BRANCH=${BRANCH:-release}
LOG="$DATA_DIR/auto-update.log"
STATE="$DATA_DIR/auto-update.state"
PREV_DIR="$APP_DIR.previous"
COMPOSE=(docker compose -f "$APP_DIR/deploy/behind-caddy/docker-compose.yml" --env-file "$ENV_FILE")

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG"; }
# Say a thing once per commit, not on every timer tick.
once() { local key="$1"; shift; if [ "$(cat "$STATE" 2>/dev/null || true)" != "$key" ]; then echo "$key" > "$STATE"; log "$@"; fi; }

[ -n "$REPO" ] && [ -n "$DATA_DIR" ] || { echo "AUTO_UPDATE_REPO and DATA_DIR must be set in $ENV_FILE" >&2; exit 1; }
exec 9> "$DATA_DIR/auto-update.lock"
flock -n 9 || exit 0

target=$(git ls-remote "https://github.com/$REPO.git" "refs/heads/$BRANCH" | cut -f1)
[[ "$target" =~ ^[0-9a-f]{40}$ ]] || { once "nobranch" "branch $BRANCH not found in $REPO"; exit 0; }
current=$(cat "$APP_DIR/DEPLOYED_COMMIT" 2>/dev/null || true)
# DEPLOYED_COMMIT may hold a short id from a manual deploy.
if [ -n "$current" ] && [[ "$target" == "$current"* ]]; then exit 0; fi
# A commit that failed to come up is not tried again until the branch moves.
if [ "$(cat "$DATA_DIR/auto-update.skip" 2>/dev/null || true)" = "$target" ]; then exit 0; fi
# Checks that failed stay failed: do not ask GitHub again every minute (its API allows 60 requests an hour).
if [ "$(cat "$STATE" 2>/dev/null || true)" = "failed-$target" ]; then exit 0; fi

checks=$(curl -fsS -m 30 -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/$REPO/commits/$target/check-runs?per_page=100" | python3 -c '
import json, sys
runs = json.load(sys.stdin).get("check_runs", [])
if not runs: print("none")
elif any(r["status"] != "completed" for r in runs): print("running")
elif all(r["conclusion"] in ("success", "skipped", "neutral") for r in runs): print("passed")
else: print("failed")') || { once "api-$target" "could not read the checks of ${target:0:7}; will retry"; exit 0; }
case "$checks" in
  passed) ;;
  running|none) once "wait-$target" "${target:0:7}: checks not finished yet, waiting"; exit 0 ;;
  *) once "failed-$target" "${target:0:7}: checks failed, not deploying"; exit 0 ;;
esac

log "deploying ${target:0:7} (was ${current:0:7})"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL -m 300 "https://codeload.github.com/$REPO/tar.gz/$target" | tar -xz -C "$work" --strip-components=1
[ -f "$work/deploy/behind-caddy/docker-compose.yml" ] || { log "ERROR the download is not this app; nothing changed"; exit 1; }

if ! diff -rq "$APP_DIR/api/alembic/versions" "$work/api/alembic/versions" >/dev/null 2>&1; then
  log "database migrations changed: taking a backup first"
  docker exec memo-backup sh /backup.sh once >> "$LOG" 2>&1 || { log "ERROR backup failed; nothing changed"; exit 1; }
fi

healthy() {
  for _ in $(seq 1 30); do
    if docker exec memo-web wget -qO- http://localhost/api/health 2>/dev/null | grep -q '"ok"' \
       && docker exec memo-web wget -qO /dev/null http://localhost/login 2>/dev/null; then return 0; fi
    sleep 3
  done
  return 1
}

# Recreating a container throws its log away. Keep the last hours of the API and web logs, so a
# problem seen around a deploy can still be looked into. Query values are dropped except a few
# harmless ones (a search query or an OAuth code must not end up in a file); note text and
# tokens are never in these logs to begin with.
save_logs() {
  local dir="$DATA_DIR/logs" stamp
  stamp=$(date '+%Y%m%d-%H%M%S')
  mkdir -p "$dir" && chmod 700 "$dir"
  for name in memo-api memo-web; do
    docker logs --timestamps --since 12h "$name" 2>&1 | python3 -c '
import re, sys
keep = {"since", "archived", "trash", "permanent", "limit", "offset"}
def clean(match):
    key = match.group(2)
    return match.group(0) if key in keep else f"{match.group(1)}{key}=-"
for line in sys.stdin:
    sys.stdout.write(re.sub(r"([?&])([A-Za-z_]+)=[^&\s\"]*", clean, line))
' > "$dir/$name-$stamp.log" || true
    chmod 600 "$dir/$name-$stamp.log"
    ls -1t "$dir/$name-"*.log 2>/dev/null | tail -n +11 | while read -r old; do rm -f "$old"; done
  done
}
save_logs || log "could not save the container logs (continuing)"

rm -rf "$PREV_DIR"
cp -a "$APP_DIR" "$PREV_DIR"
for image in behind-caddy-memo-api behind-caddy-memo-web; do docker tag "$image:latest" "$image:previous"; done

install_code() {  # $1 = source tree; keeps the settings file
  cp -p "$ENV_FILE" "$DATA_DIR/.env.keep"
  rm -rf "$APP_DIR/api" "$APP_DIR/web" "$APP_DIR/caddy" "$APP_DIR/scripts" "$APP_DIR/docs" "$APP_DIR/deploy"
  cp -a "$1/." "$APP_DIR/"
  mv "$DATA_DIR/.env.keep" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}

install_code "$work"
if "${COMPOSE[@]}" build >> "$LOG" 2>&1 && "${COMPOSE[@]}" up -d >> "$LOG" 2>&1 && healthy; then
  echo "$target" > "$APP_DIR/DEPLOYED_COMMIT"
  echo "ok-$target" > "$STATE"
  log "deployed ${target:0:7}"
  exit 0
fi

log "ERROR ${target:0:7} did not come up; putting ${current:0:7} back"
install_code "$PREV_DIR"
for image in behind-caddy-memo-api behind-caddy-memo-web; do docker tag "$image:previous" "$image:latest"; done
"${COMPOSE[@]}" up -d >> "$LOG" 2>&1 || true
if healthy; then log "rolled back to ${current:0:7}"; else log "ERROR rollback did not come up either; needs a person"; fi
# Do not try this commit again until the branch moves.
echo "failed-$target" > "$STATE"
echo "$target" > "$DATA_DIR/auto-update.skip"
exit 1
