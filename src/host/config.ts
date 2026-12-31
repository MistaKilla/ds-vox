/** Validated configuration and endpoint helpers for the ds-vox Host plugin. */
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_STT_PATH, DEFAULT_TTS_PATH,
  type VoxConfigValues,
} from '../shared/contract.ts'

const DEFAULT_STT_TIMEOUT_MS = 60_000
const DEFAULT_TTS_TIMEOUT_MS = 120_000

/**
 * All user-editable fields are volatile so the settings Remote can update them
 * without remounting the plugin. The provider rows close over these wrappers.
 */
export const Config = z.object({
  sttEnabled: z.boolean().default(true).volatile(),
  sttUrl: z.string().default('').volatile(),
  sttPath: z.string().min(1).default(DEFAULT_STT_PATH).volatile(),
  sttTimeoutMs: z.number().min(1000).max(600_000).default(DEFAULT_STT_TIMEOUT_MS).volatile(),

  ttsEnabled: z.boolean().default(true).volatile(),
  ttsUrl: z.string().default('').volatile(),
  ttsPath: z.string().min(1).default(DEFAULT_TTS_PATH).volatile(),
  ttsTimeoutMs: z.number().min(1000).max(600_000).default(DEFAULT_TTS_TIMEOUT_MS).volatile(),
})

/** Read a plain or Loader-wrapped volatile configuration value. */
export function readValue<T>(value: unknown, fallback: T): T {
  const candidate = value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function'
    ? (value as { get: () => unknown }).get()
    : value
  return candidate === undefined ? fallback : candidate as T
}

/** Materialize the validated configuration used by providers and availability. */
export function readConfig(config: any): VoxConfigValues {
  return {
    sttEnabled: Boolean(readValue(config?.sttEnabled, true)),
    sttUrl: String(readValue(config?.sttUrl, '')),
    sttPath: String(readValue(config?.sttPath, DEFAULT_STT_PATH)),
    sttTimeoutMs: Number(readValue(config?.sttTimeoutMs, DEFAULT_STT_TIMEOUT_MS)),

    ttsEnabled: Boolean(readValue(config?.ttsEnabled, true)),
    ttsUrl: String(readValue(config?.ttsUrl, '')),
    ttsPath: String(readValue(config?.ttsPath, DEFAULT_TTS_PATH)),
    ttsTimeoutMs: Number(readValue(config?.ttsTimeoutMs, DEFAULT_TTS_TIMEOUT_MS)),
  }
}

/**
 * Join a configured base URL and endpoint path. Credentials in the URL are
 * refused so a token cannot accidentally leak into diagnostics or Git.
 */
export function buildEndpoint(baseUrl: string, path: string): string {
  const trimmed = baseUrl.trim()
  if (trimmed === '') throw new Error('The endpoint base URL is not configured')

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('The endpoint base URL is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The endpoint base URL must use http or https')
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('Put access tokens in DSH credentials, not in the endpoint URL')
  }

  const suffix = path.trim().replace(/^\/+/, '')
  if (suffix === '') throw new Error('The endpoint path is empty')
  if (/[?#]/.test(suffix)) throw new Error('The endpoint path must not contain a query or fragment')

  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${suffix}`
  url.search = ''
  url.hash = ''
  return url.href
}

/** Whether a side is enabled and has a usable endpoint. */
export function endpointReadiness(enabled: boolean, baseUrl: string, path: string, label: string):
  { phase: 'ready' } | { phase: 'failed'; message: string } {
  if (!enabled) return { phase: 'failed', message: `${label} is disabled in ds-vox settings` }
  if (baseUrl.trim() === '') return { phase: 'failed', message: `${label} endpoint is not configured in ds-vox settings` }
  try {
    buildEndpoint(baseUrl, path)
    return { phase: 'ready' }
  } catch (error) {
    return { phase: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
}
