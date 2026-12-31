/** Silero TTS provider for the ds-vox DSH read-aloud subsystem. */
import {
  TTS_MODEL, TTS_PROVIDER_ID, TTS_SAMPLE_RATE, TTS_TOKEN_REF, TTS_VOICES,
  type VoxConfigValues,
} from '../shared/contract.ts'
import { buildEndpoint, endpointReadiness } from './config.ts'
import { createAvailability, errorSnippet, fetchWithTimeout, redactSecrets, requestHeaders, resolveSecret, rethrowBodyFailure } from './http.ts'
import { parseWav } from './wav.ts'
import type { ProviderDeps } from './whisper.ts'

const CHUNK_BYTES = 32 * 768

/**
 * Create a Silero provider backed by the ds-vox farm bridge. The bridge returns
 * a complete WAV; this provider validates it and yields headerless PCM in
 * chunks to the read-aloud consumer.
 */
export function createSileroProvider({ ctx, getConfig }: ProviderDeps) {
  const availability = createAvailability(() => {
    const config = getConfig()
    const ready = endpointReadiness(config.ttsEnabled, config.ttsUrl, config.ttsPath, 'Silero TTS')
    return ready.phase === 'ready'
      ? { phase: 'ready' as const }
      : { phase: 'failed' as const, message: ready.message }
  })

  async function* synthesize(input: { text: string; voice: string }, signal: AbortSignal) {
    const config = getConfig()
    if (!config.ttsEnabled) throw new Error('Silero TTS is disabled in ds-vox settings')
    if (input.text.trim() === '') throw new Error('There is no text to speak')
    if (!TTS_VOICES.includes(input.voice as (typeof TTS_VOICES)[number])) {
      throw new Error(`Unsupported Silero voice: ${input.voice}`)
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
        model: TTS_MODEL,
        input: input.text,
        voice: input.voice,
        response_format: 'wav',
      }),
    }, signal, config.ttsTimeoutMs, 'Silero TTS')

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error(`Silero TTS server rejected the access token (HTTP ${response.status})`)
      }
      const detail = redactSecrets(await errorSnippet(response), [token])
      throw new Error(`Silero TTS server returned HTTP ${response.status}${detail === '' ? '' : `: ${detail}`}`)
    }

    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      rethrowBodyFailure(response, error)
      throw new Error('Could not read audio from the Silero TTS server')
    }

    let wav: ReturnType<typeof parseWav>
    try {
      wav = parseWav(bytes)
    } catch (error) {
      throw new Error(`Silero TTS returned invalid WAV audio: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (wav.audioFormat !== 1 || wav.channels !== 1 || wav.bitsPerSample !== 16 || wav.sampleRate !== TTS_SAMPLE_RATE) {
      throw new Error(
        `Silero TTS WAV format is unsupported (format=${wav.audioFormat}, channels=${wav.channels}, `
        + `bits=${wav.bitsPerSample}, rate=${wav.sampleRate}); expected mono 16-bit PCM at ${TTS_SAMPLE_RATE} Hz`,
      )
    }
    if (wav.data.byteLength === 0 || wav.data.byteLength % 2 !== 0) {
      throw new Error('Silero TTS returned an empty or malformed PCM stream')
    }

    for (let offset = 0; offset < wav.data.byteLength; offset += CHUNK_BYTES) {
      if (signal.aborted) throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError')
      yield wav.data.subarray(offset, Math.min(offset + CHUNK_BYTES, wav.data.byteLength))
    }
  }

  const provider = {
    info: {
      id: TTS_PROVIDER_ID,
      name: 'Silero v4_ru (ds-vox)',
      location: 'host-local' as const,
      audio: { encoding: 'pcm-s16le' as const, sampleRate: TTS_SAMPLE_RATE },
      maxCharacters: 4_000,
      voices: [...TTS_VOICES],
    },
    availability,
    synthesize,
  }

  return { provider, refresh: availability.notify }
}
