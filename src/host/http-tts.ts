/**
 * Generic HTTP speech-synthesis provider for ds-vox.
 *
 * The wire contract is JSON `{model, input, voice, response_format}` in and a
 * complete WAV response out. The current DSH provider contract fixes the
 * delivery format at 48 kHz mono 16-bit PCM, so services must return that
 * format. No particular model, voice set, or vendor is assumed: the model name
 * and offered voice ids are configuration values.
 */
import {
  DEFAULT_TTS_MODEL, TTS_PROVIDER_ID, TTS_SAMPLE_RATE, TTS_TOKEN_REF,
  type VoxConfigValues,
} from '../shared/contract.ts'
import { buildEndpoint, endpointReadiness, type ProviderDeps } from './config.ts'
import { createAvailability, errorSnippet, fetchWithTimeout, redactSecrets, requestHeaders, resolveSecret, rethrowBodyFailure } from './http.ts'
import { parseWav } from './wav.ts'

const CHUNK_BYTES = 32 * 768

/**
 * The service returns a complete WAV; this provider validates it and yields
 * headerless PCM in chunks to the read-aloud consumer.
 */
export function createHttpTtsProvider({ ctx, getConfig }: ProviderDeps) {
  const availability = createAvailability(() => {
    const config = getConfig()
    const ready = endpointReadiness(config.ttsEnabled, config.ttsUrl, config.ttsPath, 'HTTP TTS')
    return ready.phase === 'ready'
      ? { phase: 'ready' as const }
      : { phase: 'failed' as const, message: ready.message }
  })

  async function* synthesize(input: { text: string; voice: string }, signal: AbortSignal) {
    const config = getConfig()
    if (!config.ttsEnabled) throw new Error('HTTP TTS is disabled in ds-vox settings')
    if (input.text.trim() === '') throw new Error('There is no text to speak')
    if (!config.ttsVoices.includes(input.voice)) {
      throw new Error(`Unsupported TTS voice: ${input.voice}`)
    }

    const endpoint = buildEndpoint(config.ttsUrl, config.ttsPath)
    const token = await resolveSecret(ctx, TTS_TOKEN_REF)
    const response = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: requestHeaders(token, {
        Accept: 'audio/wav, application/json',
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify({
        model: config.ttsModel.trim() || DEFAULT_TTS_MODEL,
        input: input.text,
        voice: input.voice,
        response_format: 'wav',
      }),
    }, signal, config.ttsTimeoutMs, 'HTTP TTS')

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error(`HTTP TTS service rejected the access token (HTTP ${response.status})`)
      }
      const detail = redactSecrets(await errorSnippet(response), [token])
      throw new Error(`HTTP TTS service returned HTTP ${response.status}${detail === '' ? '' : `: ${detail}`}`)
    }

    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      rethrowBodyFailure(response, error)
      throw new Error('Could not read audio from the HTTP TTS service')
    }

    let wav: ReturnType<typeof parseWav>
    try {
      wav = parseWav(bytes)
    } catch (error) {
      throw new Error(`HTTP TTS service returned invalid WAV audio: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (wav.audioFormat !== 1 || wav.channels !== 1 || wav.bitsPerSample !== 16 || wav.sampleRate !== TTS_SAMPLE_RATE) {
      throw new Error(
        `HTTP TTS service WAV format is unsupported (format=${wav.audioFormat}, channels=${wav.channels}, `
        + `bits=${wav.bitsPerSample}, rate=${wav.sampleRate}); expected mono 16-bit PCM at ${TTS_SAMPLE_RATE} Hz`,
      )
    }
    if (wav.data.byteLength === 0 || wav.data.byteLength % 2 !== 0) {
      throw new Error('HTTP TTS service returned an empty or malformed PCM stream')
    }

    for (let offset = 0; offset < wav.data.byteLength; offset += CHUNK_BYTES) {
      if (signal.aborted) throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError')
      yield wav.data.subarray(offset, Math.min(offset + CHUNK_BYTES, wav.data.byteLength))
    }
  }

  const provider = {
    info: {
      id: TTS_PROVIDER_ID,
      name: 'HTTP speech synthesis (ds-vox)',
      location: 'host-local' as const,
      audio: { encoding: 'pcm-s16le' as const, sampleRate: TTS_SAMPLE_RATE },
      maxCharacters: 4_000,
      // A getter keeps the offered voices in sync with volatile settings. The
      // DSH registry spreads this info into every snapshot it publishes.
      get voices(): string[] { return [...getConfig().ttsVoices] },
    },
    availability,
    synthesize,
  }

  return { provider, refresh: availability.notify }
}
