#!/usr/bin/env bash
# Forward the farm's loopback-only Whisper and TTS ports to local ports for the
# plugin. Run this in a separate terminal while using ds-vox with the farm.
# The plugin's local example settings then use:
#   STT http://127.0.0.1:18082  TTS http://127.0.0.1:18090
set -euo pipefail

FARM="${1:-farm}"
WHISPER_PORT="${2:-18082}"
TTS_PORT="${3:-18090}"

exec ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -L "127.0.0.1:${WHISPER_PORT}:127.0.0.1:8082" \
  -L "127.0.0.1:${TTS_PORT}:127.0.0.1:8090" \
  "$FARM"
