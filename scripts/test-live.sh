#!/usr/bin/env bash
# Run every test against a throwaway database, never the real notes.
#
#   bash scripts/test-live.sh
#
# Local use (Git Bash on Windows, Linux, macOS): needs the memo-postgres container running
# (`docker compose up -d memo-postgres`) and the API venv with requirements-dev.txt installed.
# It creates the database `memo_test_<pid>`, starts the API on 127.0.0.1:8000 against it,
# runs the live API tests and the offline tests, then stops the API and drops the database.
#
# ENCRYPTED=1 runs the same tests against an account with encrypted notes (docs/ENCRYPTION.md).
#
# CI: set TEST_DATABASE_URL to an empty database you already have; nothing is created or dropped.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -x api/.venv/Scripts/python.exe ]]; then PY="$ROOT/api/.venv/Scripts/python.exe"
elif [[ -x api/.venv/bin/python ]]; then PY="$ROOT/api/.venv/bin/python"
else PY="${PYTHON:-python}"; fi

LOG_DIR="${TEST_LOG_DIR:-$(mktemp -d)}"
mkdir -p "$LOG_DIR/uploads"
CONTAINER="${POSTGRES_CONTAINER:-memo-postgres}"
DB_NAME=""
API_PID=""

psql_admin() { docker exec "$CONTAINER" psql -U memo -d memo -Atc "$1"; }

cleanup() {
  if [[ -n "$API_PID" ]]; then
    kill "$API_PID" 2>/dev/null || true
    # On Windows the venv launcher leaves the real server as a child process.
    if command -v taskkill >/dev/null 2>&1; then
      for pid in $(netstat -ano 2>/dev/null | grep -E "127\.0\.0\.1:8000 .*LISTENING" | awk '{print $NF}' | sort -u); do
        taskkill //PID "$pid" //T //F >/dev/null 2>&1 || true
      done
    fi
  fi
  if [[ -n "$DB_NAME" ]]; then psql_admin "drop database if exists $DB_NAME" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

if curl -sf -m 2 http://127.0.0.1:8000/api/health >/dev/null 2>&1; then
  echo "Port 8000 already serves an API (probably your real notes). Stop it first." >&2
  exit 1
fi

if [[ -n "${TEST_DATABASE_URL:-}" ]]; then
  export DATABASE_URL="$TEST_DATABASE_URL"
else
  DB_NAME="memo_test_$$"
  psql_admin "create database $DB_NAME" >/dev/null
  export DATABASE_URL="postgresql://memo:memo@localhost:5432/$DB_NAME"
fi
export PYTHONIOENCODING=utf-8
export JWT_SECRET="test-secret-test-secret-test-secret-0000"
export INITIAL_USER_EMAIL="admin@local" INITIAL_USER_PASSWORD="1234"
export UPLOAD_DIR="$LOG_DIR/uploads"
# The server must not add daily notes while a test counts them; test_daily_server.py runs that check itself.
export DAILY_CHECK_SECONDS=0
export GOOGLE_TEST_BASE="http://127.0.0.1:8765"
# test_push.py sends what is due itself, to its own push server.
export PUSH_CHECK_SECONDS=0 PUSH_TEST_BASE="http://127.0.0.1:8766"

(cd api && "$PY" -m alembic upgrade head >"$LOG_DIR/alembic.log" 2>&1 && "$PY" -m app.bootstrap >/dev/null)
if [[ -n "${ENCRYPTED:-}" ]]; then "$PY" scripts/owner_key.py; echo "The notes of the owner are encrypted."; fi
(cd api && exec "$PY" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 >"$LOG_DIR/api.log" 2>&1) &
API_PID=$!
for _ in $(seq 60); do curl -sf -m 2 http://127.0.0.1:8000/api/health >/dev/null 2>&1 && break; sleep 0.5; done
curl -sf -m 2 http://127.0.0.1:8000/api/health >/dev/null || { echo "API did not start; see $LOG_DIR/api.log" >&2; exit 1; }

failed=0
run() {
  local name="$1"; shift
  if "$@" </dev/null >"$LOG_DIR/$name.log" 2>&1; then echo "ok    $name"
  else echo "FAIL  $name"; tail -15 "$LOG_DIR/$name.log"; failed=1; fi
}

cd scripts
for t in test_trash_and_conflict test_client_ids smoke_test test_note_names test_link_rename_commit test_move_notes test_wikilinks_api test_templates_api test_daily_server test_shortcuts_api test_agent_api test_agent_full_access test_agent_links test_locked_folders test_folder_archive test_graph_api test_obsidian_import test_calendar test_google_account test_push test_many_requests test_accounts test_auth test_encryption; do
  run "$t" "$PY" "$t.py"
done
# These import the app without a database server.
for t in test_todo_dates test_backlinks test_template_variables test_wikilink_paths test_search_snippets test_stored_files; do
  run "$t" env -u DATABASE_URL "$PY" "$t.py"
done
# test_editor_browser.cjs, test_sidebar_select.cjs, test_graph_browser.cjs, test_swipe_browser.cjs, test_accounts_browser.cjs and test_transcribe_browser.cjs need the web app too: `dev-linux.sh up`, or the "editor" job in CI.
for t in test_*.cjs; do
  [[ "$t" == test_editor_browser.cjs || "$t" == test_sidebar_select.cjs || "$t" == test_graph_browser.cjs || "$t" == test_swipe_browser.cjs || "$t" == test_accounts_browser.cjs || "$t" == test_transcribe_browser.cjs ]] || run "$t" node "$t"
done

if grep -q "Traceback" "$LOG_DIR/api.log"; then echo "FAIL  server log has a traceback: $LOG_DIR/api.log"; failed=1; fi
[[ $failed -eq 0 ]] && echo "ALL TESTS PASSED" || { echo "SOME TESTS FAILED (logs: $LOG_DIR)"; exit 1; }
