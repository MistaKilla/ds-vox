/** Shared identifiers for the Host and browser halves of ds-vox. */

export const PACKAGE_NAME = 'ds-vox'
export const SETTINGS_NAMESPACE = 'ds-vox'

export const STT_PROVIDER_ID = 'vox-whisper'
export const TTS_PROVIDER_ID = 'vox-silero'

export const STT_TOKEN_REF = 'DS_VOX_STT_TOKEN'
export const TTS_TOKEN_REF = 'DS_VOX_TTS_TOKEN'

export const STT_LANGUAGES = ['auto', 'ru', 'en'] as const
export const TTS_VOICES = ['baya', 'kseniya', 'aidar', 'eugene'] as const
export const TTS_SAMPLE_RATE = 48_000
export const TTS_MODEL = 'silero-v4_ru'

export const DEFAULT_STT_PATH = '/inference'
export const DEFAULT_TTS_PATH = '/v1/audio/speech'

export const CONFIG_FIELDS = {
  sttEnabled: 'sttEnabled',
  sttUrl: 'sttUrl',
  sttPath: 'sttPath',
  sttTimeoutMs: 'sttTimeoutMs',
  ttsEnabled: 'ttsEnabled',
  ttsUrl: 'ttsUrl',
  ttsPath: 'ttsPath',
  ttsTimeoutMs: 'ttsTimeoutMs',
} as const

export type VoxConfigValues = {
  sttEnabled: boolean
  sttUrl: string
  sttPath: string
  sttTimeoutMs: number
  ttsEnabled: boolean
  ttsUrl: string
  ttsPath: string
  ttsTimeoutMs: number
}
