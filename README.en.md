[English](README.en.md) | [Русский](README.md)

# ds-vox

Voice input and read-aloud for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

`ds-vox` adds a microphone to the DSH composer and a read-aloud control under assistant messages. It connects to your own HTTP speech-recognition (STT) and speech-synthesis (TTS) services. Neither services nor models are included: addresses, paths, model ids, and voices are settings, so the plugin is not tied to a particular vendor or model.

## Features

- **Voice input.** A microphone button next to the model selector. The browser records audio, converts it to 16 kHz mono WAV, and sends it to the configured STT service. The transcript is inserted into the message draft as editable text; it is not sent automatically.
- **Read-aloud.** A **Read aloud** control appears under every assistant message with text, including interim updates. The plugin asks DSH's built-in `readAloud` for the message segments, synthesizes them through the configured TTS service, and plays them in the browser. Each click starts the chosen message from its beginning; clicking again stops playback.
- **Global stop.** While anything is playing, the composer toolbar shows **Stop playback**. It is available from any Session and at any scroll position.
- **Independent configuration.** STT and TTS can be enabled, disabled, and configured separately. With TTS disabled or unconfigured there are no read-aloud controls; with STT disabled or unconfigured there is no microphone button. Other DSH features keep working.
- **Secrets outside the repository.** Addresses, paths, models, voices, and timeouts live in the DSH profile. Tokens are stored in DSH Credentials and are never returned to the browser.
- **Two interface languages.** Russian and English; other locales fall back to English.

## Before you start

- DSH `0.4.0-rc.1` (compatibility is declared for `^0.4.0-rc.1`, i.e. `0.4.x`).
- Node.js 20+ and npm only if you build the plugin from source.
- A microphone and permission for the browser window running DSH, for voice input.
- **A running HTTP speech-recognition service** and **a running HTTP speech-synthesis service** that you choose and start yourself. They may run on the same machine or elsewhere, but must be reachable from the machine running the DSH Host. The browser talks only to DSH and never connects to STT/TTS directly.
- The plugin does not install, start, or include STT/TTS services or their models. It only connects to them over the HTTP contract below.

## HTTP contract

The plugin calls the services from the machine running the DSH Host. The base URL and path are configured separately; the defaults are `/inference` for STT and `/v1/audio/speech` for TTS.

### Speech recognition

`POST <base URL><path>` with a `multipart/form-data` body:

- `file` — the recorded WAV (`recording.wav`, `audio/wav`), 16 kHz, mono, 16-bit PCM;
- `response_format=json`;
- `language` — `ru`, `en`, or `auto` (always sent, including `auto`);
- `model` — optional; the plugin sends it only when a model is configured.

A successful response is `200` with a JSON object containing a string `text` field:

```json
{"text":"recognized text"}
```

If a token is configured, the plugin adds `Authorization: Bearer <token>`. Responses `401`/`403` are treated as authorization failures; any other non-`2xx` response is a service error.

### Speech synthesis

`POST <base URL><path>` with a JSON body:

```json
{
  "model": "default",
  "input": "Text to speak",
  "voice": "default",
  "response_format": "wav"
}
```

- `model` — the value from the **Model** setting; `default` unless changed;
- `input` — the message text or one segment of it;
- `voice` — one of the ids listed in the **Voices** setting;
- `response_format` — always `wav`.

A successful response is `200` with a WAV file: 48 kHz, mono, 16-bit PCM. The plugin expects one complete WAV per request and passes it to DSH as PCM chunks. If a token is configured, it uses `Authorization: Bearer <token>`.

### Settings and extension

These two contracts are the interface between the plugin and your services. No model name is baked into the plugin: STT may omit the model or send any id you configure, and TTS takes both the model and the voice list from settings. Any service that follows the contract works regardless of the model behind it.

This release ships one HTTP adapter for STT and one for TTS. A service with a different protocol (for example, streaming WebSocket, a different request shape, or raw PCM) needs a separate Host-side adapter. The user-facing settings and interface are already independent of a particular model name.

## Installation

### From a local folder

```powershell
npm ci
npm run verify
```

Open **Plugins → Add plugin** and select the local folder of this repository. After installation, enable **DS Vox** and open its card: the **Settings** tab contains the STT and TTS controls.

To publish through npm, package it with `npm publish`; `prepack` runs `npm run build` automatically. Plugin-index preparation is described in [market/README.md](market/README.md).

### Compatibility with the official voice bundles

Do not enable the official **Voice input** and **Read aloud** plugins together with `ds-vox`: they register the same DSH services. Those optional bundles are disabled in a stock profile; `ds-vox` supplies the needed service rows, API, and browser controls itself.

## Settings

Open **Plugins → DS Vox → Settings**.

- **Speech recognition (HTTP):** enable switch, service URL, path, model (optional), timeout, recognition language, token.
- **Speech synthesis (HTTP):** enable switch, service URL, path, model, timeout, voice list, selected voice, token.
- Addresses and paths must be reachable from the machine running the DSH Host, not from a browser on another device.
- **Model** for STT may be left blank, in which case the `model` field is not sent. For TTS the default is `default`; an empty field also means `default`.
- **Voices** is a comma-separated list of voice ids. The first id is the default voice; the service must accept these ids. The list is saved with the settings and becomes the options in the **Voice** selector after saving. The selected voice applies immediately when chosen.
- **Recognition language** is sent to the service as a hint. Russian is selected by default; automatic detection depends on the service and can misidentify short phrases.
- **Save settings** stores addresses, paths, models, voices, timeouts, and switches, as well as any non-empty token drafts. Each token also has its own save and remove buttons.
- On a revision conflict (settings changed in another window) the panel never silently overwrites the other changes: it re-reads the configuration, refreshes the form, and asks you to review and save again.
- A token is entered in a password field. After saving, its full value is not shown; DSH may return only a mask.

### Where data is stored

- Addresses, paths, models, voices, timeouts, and switches are stored in the plugin configuration in the DSH profile, outside the repository folder.
- Tokens are stored in DSH Credentials under `DS_VOX_STT_TOKEN` and `DS_VOX_TTS_TOKEN`.
- The plugin does not read `.env` from its folder. `.env.example` files contain only empty placeholders.

## Usage

1. Enable STT and/or TTS in Settings and save the addresses and paths.
2. **Voice input:** click the microphone button next to the model selector. Allow microphone access if the browser asks. While recording, the level meter, timer, and Stop/Cancel buttons are shown. After stopping, the transcript appears in the draft for review; send it manually. If the draft changed while transcribing, the text can be inserted at the current caret or discarded.
3. **Read aloud:** click **Read aloud** under an assistant message; it becomes **Stop reading**. The control reads that message from its beginning; after a stop or an error, starting it again begins from the beginning. While playback is active, the composer shows a global **Stop playback** button available from any Session and scroll position. Playback is segmented. Code, tables, images, formulas, and other markup DSH does not treat as speech are not read.

## Example services

Everything in this section is an **optional example**, not part of the plugin and not a requirement for your installation. Any service that follows the contract above will work.

### STT: whisper.cpp server

[whisper.cpp](https://github.com/ggml-org/whisper.cpp) can be built with its server and run separately from DSH. Flag names vary by version — check the project's documentation; a typical launch looks like this:

```bash
whisper-server --host 127.0.0.1 --port 8080 --model /path/to/ggml-model.bin
```

Then use these `ds-vox` settings:

| Setting | Value |
|---|---|
| Service URL | `http://127.0.0.1:8080` |
| Path | `/inference` |
| Model | leave empty |
| Language | Russian (or whichever language you need) |

If your build uses a different path or request shape, set the path according to the service documentation; an incompatible protocol needs a separate adapter.

### TTS: example bridge

[`examples/tts-bridge`](examples/tts-bridge/README.md) contains a small optional HTTP wrapper around Silero `v4_ru`. It runs on CPU, listens on `127.0.0.1:8090`, and implements the JSON/WAV contract. Model weights are not included in the repository or npm package, and the example requires Python and PyTorch; install details are in the [example README](examples/tts-bridge/README.md).

Once it is running, use:

| Setting | Value |
|---|---|
| Service URL | `http://127.0.0.1:8090` |
| Path | `/v1/audio/speech` |
| Model | `default` |
| Voices | `default` (the example also accepts `aidar`, `baya`, `kseniya`, `eugene`) |

### A service on another machine

If STT or TTS runs on a machine other than the DSH Host, use an HTTPS reverse proxy that checks a token or an SSH tunnel. For example, for the local TTS bridge:

```bash
ssh -N -L 127.0.0.1:8090:127.0.0.1:8090 user@speech-host
```

Then set `http://127.0.0.1:8090` in ds-vox. User names, addresses, and ports here are examples only.

## Security and remote access

- Expose only an HTTPS reverse proxy with token checks; never open raw STT/TTS ports to the internet.
- The plugin sends the saved token in the `Authorization: Bearer` header. It refuses credentials embedded in URLs and does not accept tokens in URLs. A warning is shown for a non-local HTTP address because the token would travel unencrypted.
- Some STT servers do not validate Bearer tokens themselves. If the service is reachable beyond localhost, put a token-checking proxy in front of it.
- Recorded audio goes only to the configured STT endpoint. Reply text goes only to the configured TTS endpoint. Session history and system prompts are not sent to either service.
- The plugin writes no audio to disk: recordings, WAV bytes, and PCM stay in browser and Host memory until the operation finishes. Microphone tracks are released on cancel or session change; stopping playback or unloading the plugin closes the `AudioContext`.
- The plugin does not log tokens; if a service echoes a token in an error message, it is replaced with `[redacted]`.
- Retention and processing on the STT/TTS service you choose are governed by that service.

## Limitations

- Only complete recordings are supported; this version has no streaming recognition, automatic send, VAD, or barge-in.
- Only assistant messages with text can be read; a message still being generated cannot be read. Interim assistant updates are read like final messages.
- Only the chosen message is read; following messages in the turn are not started automatically. This is not a line-count truncation.
- The current TTS adapter accepts only a complete WAV per segment: 48 kHz, mono, 16-bit PCM. Convert another format or sample rate in the service, or add an adapter that converts it. There is no first-word streaming synthesis.
- The current STT adapter expects a multipart request and JSON with a `text` field. Other protocols require a separate adapter.
- Only one Bearer token per service is supported; custom headers, query parameters, and other authorization schemes are not configurable.
- If you switch to another Session while a message is playing, audio may continue; the global **Stop playback** button in the new Session stops it.
- DSH speech APIs are experimental and may change between releases. The supported range is pinned to `0.4.x`; upgrading DSH requires test runs.
- Do not enable the official Voice input / Read aloud bundles together with `ds-vox`.

## Troubleshooting

- **No microphone button.** Make sure STT is enabled, its URL and path are filled in, the **HTTP STT** provider is registered, and the service is reachable from the DSH Host. Check the browser's microphone permission.
- **STT is unreachable or returns an error.** Check that the service is running and answering at the configured address and path, that no firewall blocks it, and that the token (if required) matches the setting.
- **HTTP 401/403.** The service or proxy rejected the token. Save the same Bearer token in ds-vox that the service or reverse proxy expects.
- **Russian speech is transcribed as English.** Select **Russian** in the STT settings: automatic detection depends on the service and may misidentify short phrases.
- **No read-aloud controls.** Make sure TTS is enabled, its URL and path are filled in, the **HTTP TTS** provider is registered, and the voice list is non-empty.
- **Read aloud does not start or returns an error.** Check service reachability, the token, the model, whether the selected voice is in the configured list, and that the service returns 48 kHz mono 16-bit PCM WAV.
- **`Unsupported TTS voice` / `400`.** Add the voice id to **Voices**, save the settings, and select the voice from the list, or use a model and voice your service supports.
- **The selected voice disappeared after an update.** Earlier builds hardcoded the voice list; it is now configurable. Add the needed ids to **Voices** and select the voice again.
- **A provider is missing after upgrading from an early build.** The DSH profile may still contain an old provider id (`vox-whisper` or `vox-silero`). Update the saved entry to `vox-stt-http`/`vox-tts-http`, or remove the old selection from the profile and reload the plugin.
- **HTTP 404.** Check the path: STT and TTS may differ from the default paths.

## Development

```powershell
npm ci
npm run typecheck
npm run build
npm test
npm run verify
```

- Host providers: [`src/host`](src/host) — HTTP STT/TTS, URL validation, WAV parsing, token redaction, timeouts, and cancellation.
- Client: [`src/client`](src/client) — recording and level meter, draft insertion, settings panel, locales, vendored Remotes, and the plugin's own audio player.
- Shared contract and identifiers: [`src/shared/contract.ts`](src/shared/contract.ts).
- DSH composition: [`cordis.patch.yml`](cordis.patch.yml).
- Tests: [`tests`](tests) — provider contract tests against loopback mock servers. The optional TTS example has its own tests in [`examples/tts-bridge/test_server.py`](examples/tts-bridge/test_server.py).

The build writes the Host half to `lib/index.js` and the browser half to `lib/client.js`. Metadata icons and locales are in `icon.svg`, `locale/en.json`, and `locale/ru.json`. Publication preparation is documented in [market/README.md](market/README.md).

## License and third-party code

This project is [MIT](LICENSE) licensed. The built artifacts include adapted portions of DeepSeek Harness and `schemastery` (both MIT); notices and license texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Models, weights, and external STT/TTS services are not included and are governed by their own terms.
