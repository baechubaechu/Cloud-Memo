#!/usr/bin/env bash
# Set the memo password on this server. Asks twice without showing it, and signs every device out.
#   bash /opt/cloud-memo/deploy/behind-caddy/set-password.sh
# Prompts are in English on purpose: Korean text is often garbled in an SSH terminal on Windows.
set -euo pipefail
cd "$(dirname "$0")/../.."

read -r -s -p "New memo password: " first; echo
read -r -s -p "Again: " second; echo
if [ "$first" != "$second" ]; then echo "The two entries differ. Nothing was changed."; exit 1; fi
if [ "${#first}" -lt 10 ]; then echo "Use at least 10 characters. Nothing was changed."; exit 1; fi

# The password goes in on stdin, so it is not visible in the process list or in shell history.
printf '%s\n' "$first" | docker compose -f deploy/behind-caddy/docker-compose.yml --env-file deploy/behind-caddy/.env \
  exec -T memo-api python -c '
import sys
password = sys.stdin.readline().rstrip("\n")
sys.argv = ["change_password_cli", "--password", password]
from app.scripts.change_password_cli import main
raise SystemExit(main())
' >/dev/null
echo "Password changed. Every device has to log in again."
