# Example HTTP TTS bridge

This is an **optional example** of an HTTP speech-synthesis service for
`ds-vox`, built around Silero `v4_ru`. It is not part of the plugin package
and the plugin does not require it: any service that implements the HTTP
contract described below can be used instead.

The service runs on CPU, uses the Python standard library for HTTP, and loads
the Silero model through PyTorch. It binds to `127.0.0.1:8090` by default.

## Requirements

- Linux or another Unix-like system (the helper scripts are POSIX shell).
- Python 3.10+ and PyTorch with `torch.package` (a CPU build is enough).
- The Silero `v4_ru.pt` model file. Model weights are **not** included in this
  repository; obtain them from the model's upstream distribution and follow
  its license.

## Run it

From the repository root:

```bash
cd examples/tts-bridge
python3 -m venv .venv
. .venv/bin/activate
pip install --index-url https://download.pytorch.org/whl/cpu torch

mkdir -p models
cp /path/to/v4_ru.pt models/v4_ru.pt
cp .env.example .env
bash start.sh
```

Check that it is up:

```bash
curl -sS http://127.0.0.1:8090/health
```

`start.sh` starts the service in the background and waits for a healthy
response. It writes `run/server.pid` and `run/server.log`; stop it with
`bash stop.sh`.

Then point `ds-vox` at it:

| Setting | Value |
|---|---|
| Service URL | `http://127.0.0.1:8090` |
| Path | `/v1/audio/speech` |
| Model | `default` (the example ignores this field) |
| Voices | `default` (also accepts `aidar`, `baya`, `kseniya`, `eugene`) |

The `default` voice is an alias for the example's default speaker, `aidar`.

## HTTP contract

### `GET /health`

Returns `200` when the model is loaded, otherwise `503`:

```json
{"status":"ok","model":"silero-v4_ru","loaded":true,"voices":["aidar","baya","kseniya","eugene"]}
```

`/health` is available without a token.

### `POST /v1/audio/speech`

Request body (JSON, at most 64 KiB, `Content-Length` required):

```json
{
  "model": "default",
  "input": "Привет! Это проверка синтеза речи.",
  "voice": "default",
  "response_format": "wav"
}
```

- `input` is required, at most 4000 characters.
- `voice` is optional and defaults to `aidar`; `default` maps to `aidar`.
- `response_format` is optional and must be `wav`.
- `model` is optional and ignored.

A successful response is `200 audio/wav`: mono, 16-bit PCM, 48000 Hz. Errors
use JSON bodies such as `{"error":{"message":"...","type":"invalid_request_error"}}`.
Common status codes are `400` (invalid input), `401` (bad token), `404`
(unknown path), `405` (wrong method), `411`/`413` (body framing/size), `500`
(synthesis failed), and `503` (model not loaded).

The service serializes inference with a lock. Long text is split into smaller
pieces with short pauses between them. It does not stream audio: each request
returns one complete WAV.

## Configuration

Copy `.env.example` to `.env` and edit as needed, or export the same variables
in the shell.

| Variable | Default | Purpose |
|---|---|---|
| `DS_VOX_TTS_PORT` | `8090` | Port on `127.0.0.1` |
| `DS_VOX_TTS_THREADS` | `4` | Torch CPU threads (1–64) |
| `DS_VOX_TTS_MODEL` | `models/v4_ru.pt` | Path to the model file |
| `DS_VOX_TTS_PYTHON` | `python3` | Interpreter used by `start.sh`/`stop.sh` |
| `DS_VOX_TTS_RUN_DIR` | `run` | Directory for the PID file and log |
| `DS_VOX_TTS_START_TIMEOUT` | `60` | Seconds `start.sh` waits for health |
| `DS_VOX_TTS_TOKEN` | empty | If set, requires `Authorization: Bearer <token>` on `/v1/audio/speech` |

The token is compared in constant time and is never logged. Request text and
audio are not logged either.

## Security and remote access

The service has no TLS and is intended to listen on loopback only. For a
remote machine, keep it on `127.0.0.1` and use an SSH tunnel or an HTTPS
reverse proxy that checks a token. Do not expose the raw port to the
internet. If the service is shared, set `DS_VOX_TTS_TOKEN` and save the same
token in `ds-vox` settings.

For example, from the machine running the DSH Host:

```bash
ssh -N -L 127.0.0.1:8090:127.0.0.1:8090 user@speech-host
```

Then use `http://127.0.0.1:8090` in `ds-vox`.

## Optional systemd unit

`ds-vox-tts.service` is a template. Edit its `User`, `Group`,
`WorkingDirectory`, interpreter, and model path before installing it. Do not
run it at the same time as `start.sh`.

## Tests

From the repository root (torch is not needed):

```bash
python3 examples/tts-bridge/test_server.py
```

The tests cover the health contract, WAV output, voice handling, request
limits, JSON errors, authentication, routing, and the absence of request
text/tokens from logs.
