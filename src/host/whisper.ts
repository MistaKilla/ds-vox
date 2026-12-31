/** Whisper HTTP recognizer for the ds-vox DSH speech provider. */
import {
  STT_LANGUAGES, STT_PROVIDER_ID, STT_TOKEN_REF,
  type VoxConfigValues,
} from '../shared/contract.ts'
import { buildEndpoint, endpointReadiness, readConfig } from './config.ts'
import { createAvailability, fetchWithTimeout, requestHeaders, resolveSecret, rethrowBodyFailure } from './http.ts'
import { wavDurationSeconds } from './wav.ts'

export interface ProviderDeps {
  readonly ctx: any
  readonly getConfig: () => VoxConfigValues
}

/**
 * Create a Whisper provider backed by a whisper.cpp-compatible `/inference`
 * endpoint. The provider is always registered; readiness reflects whether an
 * endpoint is configured, so settings changes take effect without a restart.
 */
export function createWhisperProvider({ ctx, getConfig }: ProviderDeps) {
  const availability = createAvailability(() => {
    const config = getConfig()
    return endpointReadiness(config.sttEnabled, config.sttUrl, config.sttPath, 'Whisper')
  })

  const preparation = {
    snapshot: availability.snapshot,
    subscribe: availability.subscribe,
    prepare(): void {},
    async cancel(): Promise<void> {},
  }

  const provider = {
    info: {
      id: STT_PROVIDER_ID,
      name: 'Whisper (ds-vox)',
      location: 'host-local' as const,
      languages: [...STT_LANGUAGES],
    },
    preparation,
    async transcribe(input: { audio: Uint8Array; language: string }, signal: AbortSignal) {
      const config = getConfig()
      if (!config.sttEnabled) throw new Error('Whisper voice input is disabled in ds-vox settings')
      const endpoint = buildEndpoint(config.sttUrl, config.sttPath)
      const token = await resolveSecret(ctx, STT_TOKEN_REF)

      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(input.audio)], { type: 'audio/wav' }), 'recording.wav')
      form.append('response_format', 'json')
      // whisper-server defaults an omitted language to English. Send `auto`
      // explicitly so the "detect automatically" choice actually auto-detects.
      form.append('language', input.language)

      const startedAt = performance.now()
      const response = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: requestHeaders(token, { Accept: 'application/json' }),
        body: form,
      }, signal, config.sttTimeoutMs, 'Whisper')
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new Error(`Whisper server rejected the access token (HTTP ${response.status})`)
        }
        throw new Error(`Whisper server returned HTTP ${response.status}`)
      }

      let payload: unknown
      try {
        payload = await response.json()
      } catch (error) {
        rethrowBodyFailure(response, error)
        throw new Error('Whisper server returned invalid JSON')
      }
      if (payload === null || typeof payload !== 'object' || typeof (payload as { text?: unknown }).text !== 'string') {
        throw new Error('Whisper server response has no text field')
      }

      return {
        text: (payload as { text: string }).text.trim(),
        audioSeconds: wavDurationSeconds(input.audio),
        inferenceSeconds: Math.max(0, (performance.now() - startedAt) / 1000),
      }
    },
  }

  return { provider, refresh: availability.notify }
}

export { readConfig }
