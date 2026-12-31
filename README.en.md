[English](README.en.md) | [Русский](README.md)

# ds-vox

Voice input and read-aloud for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

`ds-vox` adds a microphone to DSH for Whisper speech recognition and a read-aloud control under every assistant message for Silero. It builds on DSH `0.4.x`'s speech services and adds two HTTP providers, settings, its own recording control, and per-message audio playback.

## Features

- **Voice input.** A microphone button in the composer records from the browser microphone, converts the audio to 16 kHz mono WAV, and sends it to Whisper. The transcript is inserted into the message draft as editable text; it is not sent automatically.
- **Read-aloud.** A **Read aloud** control appears under every assistant message with text, including interim updates. The plugin asks DSH's `readAloud` for the message plan and its segments, synthesizes them through Silero, and plays them in the browser. Each click starts the chosen message from its beginning; clicking again stops playback. While anything is playing, a global **Stop playback** button is available in the composer toolbar.
- **Independent configuration.** STT and TTS can be enabled, disabled, and configured separately. With TTS disabled or unconfigured there are no read-aloud controls; with STT disabled or unconfigured there is no microphone button. Other DSH features keep working.
- **Secrets outside the repository.** Endpoints and timeouts live in the DSH profile. Tokens are stored in DSH Credentials and are never returned to the browser.
- **Two interface languages.** Russian and English; other locales fall back to English.

## Requirements

- DSH `0.4.0-rc.1` (the compatibility range is `^0.4.0-rc.1`, i.e. `0.4.x`).
- Node.js 20+ and npm for building from source.
- A microphone and browser microphone permission.
- For the local example: a farm running Whisper and the Silero TTS bridge (see below).

## Installation

### From a local folder

```powershell
npm ci
npm run verify
```

Open **Plugins → Add plugin** and add this repository folder. Enable **DS Vox** and open its card: the **Settings** tab contains the STT and TTS configuration.

For npm publication the package is built by `npm publish`; `prepack` runs `npm run build`. See [market/README.md](market/README.md) for the plugin index preparation.

### Compatibility with the official voice bundles

Do not enable the official **Voice input** and **Read aloud** bundles together with `ds-vox`: they register the same DSH services. Those optional bundles are disabled in a stock profile; `ds-vox` supplies the needed service rows, API, and its own browser read-aloud implementation.

## Farm services

### Whisper

The farm already has `whisper-server`:

```bash
sudo -u max /home/max/start-whisper-server.sh
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8082/
```

It accepts `POST /inference` with a multipart `file` field containing 16 kHz mono WAV. See the farm docs/scripts for startup options.

### Silero TTS bridge

[`farm/tts`](farm/tts/README.md) contains a persistent Silero `v4_ru` HTTP service. It runs on CPU, uses Python/torch from the ComfyUI venv, does not need ComfyUI to be running, and binds only to `127.0.0.1:8090`.

Short deployment (details and troubleshooting are in [farm/tts/README.md](farm/tts/README.md)):

```powershell
ssh farm "mkdir -p /home/dsh/ds-vox/tts/models"
scp farm/tts/server.py farm/tts/start.sh farm/tts/stop.sh farm/tts/test_server.py farm/tts/.env.example farm/tts/ds-vox-tts.service farm:/home/dsh/ds-vox/tts/
ssh farm "sed -i 's/\r$//' /home/dsh/ds-vox/tts/server.py /home/dsh/ds-vox/tts/start.sh /home/dsh/ds-vox/tts/stop.sh; chmod +x /home/dsh/ds-vox/tts/start.sh /home/dsh/ds-vox/tts/stop.sh; sudo install -o dsh -g dsh -m 644 /home/max/.cache/torch/hub/snakers4_silero-models_master/src/silero/model/v4_ru.pt /home/dsh/ds-vox/tts/models/v4_ru.pt; cd /home/dsh/ds-vox/tts && ./start.sh"
```

Check it:

```powershell
ssh farm "curl -s http://127.0.0.1:8090/health"
```

Expected: `{"status":"ok","model":"silero-v4_ru","loaded":true,"voices":["aidar","baya","kseniya","eugene"]}`.

### Reaching the farm from the DSH machine

The TTS bridge listens on the farm loopback only, and Whisper may be blocked by a LAN firewall. The reliable local setup is an SSH tunnel:

```powershell
.\scripts\farm-tunnel.ps1
```

or manually:

```bash
ssh -N -L 127.0.0.1:18082:127.0.0.1:8082 -L 127.0.0.1:18090:127.0.0.1:8090 farm
```

Keep the tunnel running while using the plugin. Then configure:

| Setting | STT (Whisper) | TTS (Silero) |
|---|---|---|
| Enabled | on | on |
| Service URL | `http://127.0.0.1:18082` | `http://127.0.0.1:18090` |
| Path | `/inference` | `/v1/audio/speech` |
| Token | empty for the local setup | empty for the local setup |

The default recognition language is **Russian**. Automatic detection remains selectable, but it can misidentify short Russian phrases as English; choose Russian explicitly for Russian speech. The default voice is **Baya**; the available voices are Baya, Kseniya, Aidar, and Eugene.

## Settings

Open **Plugins → DS Vox → Settings**.

- **Speech recognition (Whisper):** enable switch, base URL, path, timeout, language, token.
- **Read aloud (Silero):** enable switch, base URL, path, timeout, voice, token.
- URLs must be reachable from the machine running the DSH Host, not from a browser on another device.
- **Save settings** saves endpoints, paths, timeouts, switches, and any non-empty token drafts. Recognition language and voice apply immediately on selection. Each token also has its own Save and Remove buttons.
- On a revision conflict (settings changed in another window), the panel never silently overwrites the other change: it reloads the configuration, refreshes the form, and asks you to review the values and save again.
- Tokens are entered in password fields. A saved token is never shown in full; DSH may return only a mask.

### Where data lives

- URLs, paths, timeouts, and switches are part of the plugin configuration in the DSH profile (outside this repository).
- Tokens are stored in DSH Credentials under `DS_VOX_STT_TOKEN` and `DS_VOX_TTS_TOKEN`.
- The plugin does not read `.env` from its folder. `.env.local` is for local shell tests only and is ignored by Git; `.env.example` contains empty placeholders.

## Usage

1. Enable STT and/or TTS in Settings and save the endpoints.
2. **Voice input:** click the microphone next to the model selector, allow microphone access if prompted, and watch the level meter and timer. Use Stop to transcribe or Cancel to discard. The transcript appears in the draft for review; send it manually. If the draft changed while transcribing, the text can be inserted at the current caret or discarded.
3. **Read aloud:** click **Read aloud** under an assistant message; it becomes **Stop reading**. The control reads that message from its beginning; after a stop or an error, starting it again begins from the beginning. While reading, a global **Stop playback** button appears in the composer toolbar, available from any Session and scroll position. Playback is segmented. Code, tables, images, formulas, and other markup DSH does not treat as speech are not read.

## Security and remote access

- Expose only an HTTPS reverse proxy with authentication; never publish raw `8082`/`8090` ports to the internet.
- The TTS bridge checks `Authorization: Bearer <token>` when `DS_VOX_TTS_TOKEN` is set on the farm (`/home/dsh/ds-vox/tts/.env`, mode `600`). Enter the same token in ds-vox settings.
- `whisper.cpp` does not validate Bearer tokens itself. For remote Whisper, put a token-checking proxy in front of it; the plugin sends the saved token in the `Authorization` header.
- Use `https://` for public endpoints. The plugin rejects URLs containing credentials and never accepts tokens in URLs.
- TTS bridge logs contain no request text, audio, or tokens. The plugin does not log tokens and redacts a token echoed by an upstream error.
- Recording audio goes only to the configured STT endpoint. Reply text goes only to the configured TTS endpoint. Session history and the system prompt are not sent.
- The plugin writes no audio to disk: recordings, WAV bytes, and PCM stay in browser and Host memory until the operation finishes. The farm TTS bridge also builds WAV in memory; `run/` holds only the PID and metadata log, with no audio files. Microphone tracks are released on cancel or session change; stopping playback or unloading the plugin closes the `AudioContext`.

## Limitations

- Only complete recordings are supported; there is no streaming recognition or automatic send.
- Continuous dialog with barge-in, VAD, and partial hypotheses is a separate future task.
- Every assistant message with text gets a read-aloud control, including interim updates; messages without text (tool calls only) get no button. A message that is still being generated cannot be read.
- Only the chosen message is read; following messages of the turn are not started automatically. This is not a line-count truncation.
- If you switch to another Session while a message is playing, audio may continue; the global **Stop playback** button in the new Session's composer stops it.
- The TTS bridge returns a complete WAV per segment; the provider yields it to DSH as PCM chunks. Latency is fine for ~30 second segments, but there is no first-word streaming synthesis.
- Silero voices are Russian: `aidar`, `baya`, `kseniya`, `eugene`. English text may sound accented.
- DSH speech APIs are experimental. The supported range is pinned to `0.4.x`; upgrade testing is required.
- Do not enable the official Voice input / Read aloud bundles together with `ds-vox`.

## Troubleshooting

- **No microphone button.** Make sure STT is on, the URL and path are saved, and Settings shows Ready. The button is also hidden when the Session does not allow `speech/transcribe` or has no active Session.
- **Microphone access fails.** Allow microphone access for DSH in the OS/browser settings. Microphone capture requires a secure context: `localhost` or HTTPS.
- **Russian speech is transcribed as English.** Select Russian as the STT language: Whisper's automatic detection is unreliable on short phrases. The ds-vox default is Russian; check the value in the form after updating the plugin.
- **No Read aloud buttons.** TTS is off, or its URL/path is missing or invalid. Settings must show Ready. Do not enable the official Read aloud bundle at the same time.
- **HTTP 401/403.** Save the same token in ds-vox that `DS_VOX_TTS_TOKEN` sets on the farm or your reverse proxy uses. Whisper needs a proxy that validates the Bearer token: `whisper.cpp` itself does not.
- **Read aloud does not start.** Check `http://127.0.0.1:18090/health` through the tunnel and `/home/dsh/ds-vox/tts/run/server.log`. The bridge binds only to the farm's `127.0.0.1`.
- **Whisper is unreachable.** Check `http://127.0.0.1:18082/` through the tunnel, the `whisper-server` process, and its farm log.
- **Settings conflict.** The form has been refreshed from the profile; review the values and save again.

## Development

```powershell
npm ci
npm run typecheck
npm run build
npm test
npm run verify
```

- Host providers: [`src/host`](src/host) — Whisper and Silero, URL validation, WAV parsing, token redaction, timeouts, cancellation.
- Client: [`src/client`](src/client) — recording and level meter, draft insertion, settings panel, locales, and the vendored speech Remote.
- Shared contract: [`src/shared/contract.ts`](src/shared/contract.ts).
- DSH composition: [`cordis.patch.yml`](cordis.patch.yml).
- Tests: [`tests`](tests) — provider contract tests against loopback mock servers; the real TTS bridge has its own tests in [`farm/tts/test_server.py`](farm/tts/test_server.py).

The build writes the Host half to `lib/index.js` and the browser half to `lib/client.js`. Metadata icons and locales are in `icon.svg`, `locale/en.json`, and `locale/ru.json`. Publication preparation is documented in [market/README.md](market/README.md).

## Acknowledgements

DeepSeek Harness (MIT, Copyright (c) 2026 DeepSeek) for the speech/readAloud services, generated Remote modules, and the adapted recording, reading, and audio-player code; Silero Models for TTS; whisper.cpp for Whisper. Model weights are not bundled: Silero Models is distributed under CC BY-NC-SA 4.0; review its terms for commercial use. License texts and notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). This project is [MIT](LICENSE) licensed.
