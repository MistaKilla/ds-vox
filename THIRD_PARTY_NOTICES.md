# Third-party notices

`ds-vox` bundles the following MIT-licensed code in its built artifacts.

## DeepSeek Harness

The browser build includes adapted or vendored portions of DeepSeek Harness
`0.4.0-rc.1` speech client code: the generated speech and read-aloud Remote
contributions, the Typert remote-info helper, microphone capture/WAV encoding,
and the per-message reading controller and PCM audio player adapted from the
official read-aloud client.

Upstream packages:

- `@deepseek-ai/dsh-experimental-api-speech-to-text`
- `@deepseek-ai/dsh-typert-protocol`
- `@deepseek-ai/dsh-experimental-client-ui-voice-input`
- `@deepseek-ai/dsh-read-aloud`
- `@deepseek-ai/dsh-client-ui-read-aloud`

Copyright (c) 2026 DeepSeek

```
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Schemastery

The Host build bundles `@deepseek-ai/schemastery` `3.21.0`.

Copyright (c) 2021-present Shigma

```
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Model weights and external services

This package does not include Silero model weights, whisper.cpp models, or any
other model files. The reference farm TTS bridge loads a Silero `v4_ru` model
from the operator's own copy. Silero Models is distributed under
[CC BY-NC-SA 4.0](https://github.com/snakers4/silero-models/blob/master/LICENSE)
with its own attribution, non-commercial, and share-alike terms; review those
terms before commercial use. The Whisper server, its model files, and any
external STT/TTS endpoints used through the plugin's settings are separate
components with their own licenses and terms.
