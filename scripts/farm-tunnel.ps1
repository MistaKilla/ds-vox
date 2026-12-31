# Forward the farm's loopback-only Whisper and TTS ports to local ports for the
# plugin. Run this in a separate terminal while using ds-vox with the farm:
#   .\scripts\farm-tunnel.ps1
# The plugin's local example settings then use:
#   STT http://127.0.0.1:18082  TTS http://127.0.0.1:18090
param(
  [string]$Farm = 'farm',
  [int]$WhisperPort = 18082,
  [int]$TtsPort = 18090
)

ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 `
  -L "127.0.0.1:${WhisperPort}:127.0.0.1:8082" `
  -L "127.0.0.1:${TtsPort}:127.0.0.1:8090" `
  $Farm
