#!/usr/bin/env bash
# Start the example ds-vox HTTP TTS service (detached, CPU only).
#
# Run: ./start.sh
# The server listens on 127.0.0.1:$DS_VOX_TTS_PORT (default 8090).
set -euo pipefail

BASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Optional local settings.  The file is gitignored; variables are exported so
# the Python server (including DS_VOX_TTS_TOKEN) sees them.
if [ -f "$BASE_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$BASE_DIR/.env"
  set +a
fi

PORT="${DS_VOX_TTS_PORT:-8090}"
THREADS="${DS_VOX_TTS_THREADS:-4}"
PYTHON="${DS_VOX_TTS_PYTHON:-python3}"
MODEL="${DS_VOX_TTS_MODEL:-$BASE_DIR/models/v4_ru.pt}"
START_TIMEOUT="${DS_VOX_TTS_START_TIMEOUT:-60}"
RUN_DIR="${DS_VOX_TTS_RUN_DIR:-$BASE_DIR/run}"

case "$RUN_DIR" in
  /*) ;;
  *) RUN_DIR="$BASE_DIR/$RUN_DIR" ;;
esac
case "$MODEL" in
  /*) ;;
  *) MODEL="$BASE_DIR/$MODEL" ;;
esac
case "$PORT" in
  ''|*[!0-9]*) echo "invalid DS_VOX_TTS_PORT: $PORT" >&2; exit 1 ;;
esac

PID_FILE="$RUN_DIR/server.pid"
LOG_FILE="$RUN_DIR/server.log"
HEALTH_URL="http://127.0.0.1:${PORT}/health"

if ! command -v "$PYTHON" >/dev/null 2>&1; then
  echo "Python interpreter not found or not executable: $PYTHON" >&2
  exit 1
fi
PYTHON="$(command -v "$PYTHON")"
if [ ! -f "$MODEL" ]; then
  echo "TTS model file not found: $MODEL" >&2
  exit 1
fi

mkdir -p "$RUN_DIR"

health_ok() {
  local body
  body="$(curl -fsS --max-time 2 "$HEALTH_URL" 2>/dev/null || true)"
  [ -n "$body" ] && printf '%s' "$body" | grep -q '"status":"ok"'
}

if [ -f "$PID_FILE" ]; then
  old_pid="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
    if health_ok; then
      echo "already running: pid=$old_pid port=$PORT health=$HEALTH_URL"
      exit 0
    fi
    echo "TTS process pid=$old_pid exists but health check failed; run ./stop.sh first" >&2
    exit 1
  fi
  rm -f "$PID_FILE"
fi

# Refuse to start if something else is already listening on this port.
if "$PYTHON" - "$PORT" <<'PY'
import socket
import sys

sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
sock.settimeout(0.5)
try:
    rc = sock.connect_ex(("127.0.0.1", int(sys.argv[1])))
finally:
    sock.close()
raise SystemExit(0 if rc == 0 else 1)
PY
then
  echo "port $PORT on 127.0.0.1 is already in use by another process" >&2
  exit 1
fi

{
  echo "=== $(date -Is) starting ds-vox-tts port=$PORT threads=$THREADS model=$MODEL python=$PYTHON auth=$([ -n "${DS_VOX_TTS_TOKEN:-}" ] && echo on || echo off) ==="
} >> "$LOG_FILE"

cd "$BASE_DIR"
export DS_VOX_TTS_PORT="$PORT"
export DS_VOX_TTS_THREADS="$THREADS"
export DS_VOX_TTS_MODEL="$MODEL"
export OMP_NUM_THREADS="$THREADS"
export MKL_NUM_THREADS="$THREADS"
export CUDA_VISIBLE_DEVICES=""
export PYTHONUNBUFFERED="1"

# setsid + nohup: the service must survive the SSH session that started it.
setsid nohup "$PYTHON" "$BASE_DIR/server.py" --pid-file "$PID_FILE" \
  >> "$LOG_FILE" 2>&1 < /dev/null &
launcher_pid=$!

deadline=$((SECONDS + START_TIMEOUT))
while [ "$SECONDS" -lt "$deadline" ]; do
  response="$(curl -sS --max-time 2 -w $'\n%{http_code}' "$HEALTH_URL" 2>/dev/null || true)"
  code="${response##*$'\n'}"
  body="${response%$'\n'*}"
  if [ "$code" = "200" ] && printf '%s' "$body" | grep -q '"status":"ok"'; then
    pid="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"
    echo "started: pid=${pid:-unknown} port=$PORT health=$HEALTH_URL log=$LOG_FILE"
    exit 0
  fi
  if [ "$code" = "503" ]; then
    echo "TTS service is listening but the model failed to load:" >&2
    echo "$body" >&2
    break
  fi
  if [ -f "$PID_FILE" ]; then
    pid="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then
      echo "TTS server pid=$pid exited during startup" >&2
      break
    fi
  elif ! kill -0 "$launcher_pid" 2>/dev/null; then
    echo "TTS launcher process exited during startup" >&2
    break
  fi
  sleep 0.25
done

# Roll back a half-started instance so the next start is clean.
if [ -f "$PID_FILE" ]; then
  pid="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 25); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.2
    done
    kill -KILL "$pid" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
fi

echo "TTS startup failed (timeout ${START_TIMEOUT}s or poisoned state); last log lines:" >&2
tail -n 30 "$LOG_FILE" >&2 || true
exit 1
