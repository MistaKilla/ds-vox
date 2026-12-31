# Vendored DSH speech artifacts

These files are copied from DeepSeek Harness `0.4.0-rc.1` (MIT License,
Copyright (c) 2026 DeepSeek) so the browser half of ds-vox can mount the
official speech Remote without depending on a separate npm install.

| File | Upstream package | Upstream file |
| --- | --- | --- |
| `speech-remote.ts` | `@deepseek-ai/dsh-experimental-api-speech-to-text` | `lib/typert.remote-client.js` |
| `read-aloud-remote.ts` | `@deepseek-ai/dsh-read-aloud` | `lib/typert.remote-client.js` |
| `remote-info.ts` | `@deepseek-ai/dsh-typert-protocol` | `src/remote-info.ts` |
| `LICENSE-speech-to-text.txt` | `@deepseek-ai/dsh-experimental-api-speech-to-text` | `LICENSE` |
| `LICENSE-read-aloud.txt` | `@deepseek-ai/dsh-read-aloud` | `LICENSE` |
| `LICENSE-typert-protocol.txt` | `@deepseek-ai/dsh-typert-protocol` | `LICENSE` |

Local modifications are limited to import paths, removal of type-only imports
that do not resolve in this standalone package, and comments. `zod` remains an
external module resolved from the DSH Web shell's shared module table.

The microphone capture and WAV encoding in `../audio.ts` is adapted from
`@deepseek-ai/dsh-experimental-client-ui-voice-input` (MIT License,
Copyright (c) 2026 DeepSeek), `src/client/audio.ts`; see
`LICENSE-voice-input.txt`.

The per-message reading controller and PCM player in `../read-aloud-reader.ts`
are adapted from `@deepseek-ai/dsh-client-ui-read-aloud` (MIT License,
Copyright (c) 2026 DeepSeek), `src/client/reader.ts` and `src/client/player.ts`.
The local version starts a message from its beginning on every click and does
not keep a resume point after a failure.
