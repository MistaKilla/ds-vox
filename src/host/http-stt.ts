/**
 * Generic HTTP speech-recognition provider for ds-vox.
 *
 * The initial wire contract is multipart: WAV in `file`, `response_format=json`,
 * an explicit `language` hint, and an optional `model`; the response is JSON
 * with a string `text` field. Many local and remote servers implement this
 * shape, including whisper.cpp's `/inference` endpoint. Nothing here is tied
 * to one model: a user can point it at any service implementing the contract.
 */
import {
  STT_LANGUAGES, STT_PROVIDER_ID, STT_TOKEN_REF,
  type VoxConfigValues,
} from '../shared/contract.ts'
import { buildEndpoint, endpointReadiness, readConfig, type ProviderDeps } from './config.ts'
import { createAvailability, fetchWithTimeout, requestHeaders, resolveSecret, rethrowBodyFailure } from './http.ts'
import { wavDurationSeconds } from './wav.ts'

/**
 * The provider is always registered; readiness reflects whether an endpoint is
 * configured, so settings changes take effect without a restart.
 */
export function createHttpSttProvider({ ctx, getConfig }: ProviderDeps) {
  const availability = createAvailability(() => {
    const config = getConfig()
    return endpointReadiness(config.sttEnabled, config.sttUrl, config.sttPath, 'HTTP STT')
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
      name: 'HTTP speech recognition (ds-vox)',
      location: 'host-local' as const,
      languages: [...STT_LANGUAGES],
    },
    preparation,
    async transcribe(input: { audio: Uint8Array; language: string }, signal: AbortSignal) {
      const config = getConfig()
      if (!config.sttEnabled) throw new Error('HTTP STT is disabled in ds-vox settings')
      const endpoint = buildEndpoint(config.sttUrl, config.sttPath)
      const token = await resolveSecret(ctx, STT_TOKEN_REF)

      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(input.audio)], { type: 'audio/wav' }), 'recording.wav')
      form.append('response_format', 'json')
      // Send `auto` explicitly: some servers otherwise assume a fixed language.
      // Sending an optional model lets endpoints that need it work unchanged.
      form.append('language', input.language)
      const model = config.sttModel.trim()
      if (model !== '') form.append('model', model)

      const startedAt = performance.now()
      const response = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: requestHeaders(token, { Accept: 'application/json' }),
        body: form,
      }, signal, config.sttTimeoutMs, 'HTTP STT')
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new Error(`HTTP STT service rejected the access token (HTTP ${response.status})`)
        }
        throw new Error(`HTTP STT service returned HTTP ${response.status}`)
      }

      let payload: unknown
      try {
        payload = await response.json()
      } catch (error) {
        rethrowBodyFailure(response, error)
        throw new Error('HTTP STT service returned invalid JSON')
      }
      if (payload === null || typeof payload !== 'object' || typeof (payload as { text?: unknown }).text !== 'string') {
        throw new Error('HTTP STT service response has no text field')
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
