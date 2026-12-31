#!/usr/bin/env bash
# Stop the example ds-vox HTTP TTS service started by start.sh.
set -euo pipefail

BASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ -f "$BASE_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$BASE_DIR/.env"
  set +a
fi

RUN_DIR="${DS_VOX_TTS_RUN_DIR:-$BASE_DIR/run}"
case "$RUN_DIR" in
  /*) ;;
  *) RUN_DIR="$BASE_DIR/$RUN_DIR" ;;
esac
PID_FILE="$RUN_DIR/server.pid"

if [ ! -f "$PID_FILE" ]; then
  echo "not running (no pid file: $PID_FILE)"
  exit 0
fi

pid="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"
if ! [[ "$pid" =~ ^[0-9]+$ ]]; then
  echo "invalid pid file: $PID_FILE" >&2
  rm -f "$PID_FILE"
  exit 0
fi
if ! kill -0 "$pid" 2>/dev/null; then
  echo "not running (stale pid $pid)"
  rm -f "$PID_FILE"
  exit 0
fi

# Never signal an unrelated process that happens to reuse the PID.
if [ -r "/proc/$pid/cmdline" ]; then
  cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  if [[ "$cmdline" != *"$BASE_DIR/server.py"* ]]; then
    echo "refusing to kill pid=$pid: cmdline does not reference $BASE_DIR/server.py" >&2
    exit 1
  fi
fi

echo "stopping pid=$pid"
kill -TERM "$pid" 2>/dev/null || true
for _ in $(seq 1 50); do
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.2
done
if kill -0 "$pid" 2>/dev/null; then
  echo "pid=$pid did not stop after 10s; sending SIGKILL" >&2
  kill -KILL "$pid" 2>/dev/null || true
  sleep 0.3
fi
if kill -0 "$pid" 2>/dev/null; then
  echo "failed to stop pid=$pid" >&2
  exit 1
fi
rm -f "$PID_FILE"
echo "stopped pid=$pid"
