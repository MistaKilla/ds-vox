/** Shared identifiers for the Host and browser halves of ds-vox. */

export const PACKAGE_NAME = 'ds-vox'
export const SETTINGS_NAMESPACE = 'ds-vox'

export const STT_PROVIDER_ID = 'vox-stt-http'
export const TTS_PROVIDER_ID = 'vox-tts-http'

export const STT_TOKEN_REF = 'DS_VOX_STT_TOKEN'
export const TTS_TOKEN_REF = 'DS_VOX_TTS_TOKEN'

export const STT_LANGUAGES = ['auto', 'ru', 'en'] as const
export const TTS_SAMPLE_RATE = 48_000
export const DEFAULT_STT_MODEL = ''
export const DEFAULT_TTS_MODEL = 'default'
export const DEFAULT_TTS_VOICES = ['default'] as const

export const DEFAULT_STT_PATH = '/inference'
export const DEFAULT_TTS_PATH = '/v1/audio/speech'

export const CONFIG_FIELDS = {
  sttEnabled: 'sttEnabled',
  sttUrl: 'sttUrl',
  sttPath: 'sttPath',
  sttModel: 'sttModel',
  sttTimeoutMs: 'sttTimeoutMs',
  ttsEnabled: 'ttsEnabled',
  ttsUrl: 'ttsUrl',
  ttsPath: 'ttsPath',
  ttsModel: 'ttsModel',
  ttsVoices: 'ttsVoices',
  ttsTimeoutMs: 'ttsTimeoutMs',
} as const

export type VoxConfigValues = {
  sttEnabled: boolean
  sttUrl: string
  sttPath: string
  sttModel: string
  sttTimeoutMs: number
  ttsEnabled: boolean
  ttsUrl: string
  ttsPath: string
  ttsModel: string
  ttsVoices: string[]
  ttsTimeoutMs: number
}
