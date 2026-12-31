/**
 * Bundle details: configure generic HTTP STT and TTS endpoints, optional model
 * and voice identifiers, bearer tokens, recognition language, and read-aloud
 * voice independently. No provider or model name is baked into the form.
 *
 * Settings are written in one batch through `ctx.remote.settings.mutate` with
 * the revision last read from `describe`. A revision conflict never retries the
 * write: the panel re-reads the document, refreshes the form and revision, and
 * asks the user to review and save again. The main Save button also stores any
 * non-empty token drafts. Tokens travel only toward
 * `ctx.remote.credentials.set` and are never read back.
 */
import { useCallback, useEffect, useId, useState } from 'react'
import {
  CONFIG_FIELDS, DEFAULT_STT_MODEL, DEFAULT_STT_PATH, DEFAULT_TTS_MODEL, DEFAULT_TTS_PATH,
  DEFAULT_TTS_VOICES, SETTINGS_NAMESPACE, STT_LANGUAGES, STT_PROVIDER_ID, STT_TOKEN_REF, TTS_TOKEN_REF,
} from '../shared/contract.ts'
import { errorMessage } from './stores.ts'
import { STYLES } from './styles.ts'
import type {
  CredentialInfo, CredentialMap, ReadAloudReadiness, RemoteFailure, SettingsNamespaceView,
  SettingsPanelProps, SettingsPathOp, SpeechReadiness,
} from './types.ts'

type Tone = 'ok' | 'error'
type DotTone = 'idle' | 'ready' | 'warn' | 'error'

interface FormState {
  sttEnabled: boolean
  sttUrl: string
  sttPath: string
  sttModel: string
  sttTimeout: string
  ttsEnabled: boolean
  ttsUrl: string
  ttsPath: string
  ttsModel: string
  ttsVoices: string
  ttsTimeout: string
}

interface Notice {
  readonly tone: Tone
  readonly key: string
  readonly params?: Record<string, unknown>
  /** Raw Host diagnostic shown only as a tooltip, never inside the localized sentence. */
  readonly detail?: string
}

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly writable: boolean; readonly view: SettingsNamespaceView | null }
  | { readonly status: 'error'; readonly message: string }

interface Selector<T> {
  <S>(selector: (value: T) => S): S
}

interface StatusView {
  readonly tone: DotTone
  readonly text: string
  /** Raw Host diagnostic for the tooltip; the visible line stays localized. */
  readonly title?: string
}

const DEFAULT_STT_TIMEOUT_MS = 60_000
const DEFAULT_TTS_TIMEOUT_MS = 120_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 600_000
const TOKEN_REFS: readonly string[] = [STT_TOKEN_REF, TTS_TOKEN_REF]
const KNOWN_LANGUAGES: readonly string[] = STT_LANGUAGES

function emptyForm(): FormState {
  return {
    sttEnabled: true,
    sttUrl: '',
    sttPath: DEFAULT_STT_PATH,
    sttModel: DEFAULT_STT_MODEL,
    sttTimeout: String(DEFAULT_STT_TIMEOUT_MS),
    ttsEnabled: true,
    ttsUrl: '',
    ttsPath: DEFAULT_TTS_PATH,
    ttsModel: DEFAULT_TTS_MODEL,
    ttsVoices: DEFAULT_TTS_VOICES.join(', '),
    ttsTimeout: String(DEFAULT_TTS_TIMEOUT_MS),
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
}

function boolField(config: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = config[key]
  return typeof value === 'boolean' ? value : fallback
}

function textField(config: Record<string, unknown>, key: string, fallback: string): string {
  const value = config[key]
  return typeof value === 'string' ? value : fallback
}

function timeoutField(config: Record<string, unknown>, key: string, fallback: number): string {
  const value = config[key]
  return String(typeof value === 'number' && Number.isFinite(value) ? value : fallback)
}

function voicesField(config: Record<string, unknown>): string {
  const value = config[CONFIG_FIELDS.ttsVoices]
  if (Array.isArray(value)) {
    const voices = value.filter((voice): voice is string => typeof voice === 'string' && voice.trim() !== '')
    if (voices.length > 0) return voices.join(', ')
  }
  return DEFAULT_TTS_VOICES.join(', ')
}

/** Read the resolved namespace value into editable text fields. */
function formFromValue(value: unknown): FormState {
  const config = asRecord(value)
  return {
    sttEnabled: boolField(config, CONFIG_FIELDS.sttEnabled, true),
    sttUrl: textField(config, CONFIG_FIELDS.sttUrl, ''),
    sttPath: textField(config, CONFIG_FIELDS.sttPath, DEFAULT_STT_PATH),
    sttModel: textField(config, CONFIG_FIELDS.sttModel, DEFAULT_STT_MODEL),
    sttTimeout: timeoutField(config, CONFIG_FIELDS.sttTimeoutMs, DEFAULT_STT_TIMEOUT_MS),
    ttsEnabled: boolField(config, CONFIG_FIELDS.ttsEnabled, true),
    ttsUrl: textField(config, CONFIG_FIELDS.ttsUrl, ''),
    ttsPath: textField(config, CONFIG_FIELDS.ttsPath, DEFAULT_TTS_PATH),
    ttsModel: textField(config, CONFIG_FIELDS.ttsModel, DEFAULT_TTS_MODEL),
    ttsVoices: voicesField(config),
    ttsTimeout: timeoutField(config, CONFIG_FIELDS.ttsTimeoutMs, DEFAULT_TTS_TIMEOUT_MS),
  }
}

/** @returns the timeout in milliseconds, or null when it is outside the Host's accepted range. */
function parseTimeout(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value < MIN_TIMEOUT_MS || value > MAX_TIMEOUT_MS) return null
  return value
}

/** @returns whether a non-empty URL would be refused by the Host's endpoint builder. */
function urlProblem(input: string): boolean {
  const text = input.trim()
  if (text === '') return false
  try {
    const url = new URL(text)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return true
    return url.username !== '' || url.password !== ''
  } catch (_invalid) { return true }
}

/** @returns whether an HTTP URL leaves the local machine, so a bearer token would travel in clear text. */
function insecureHttp(input: string): boolean {
  const text = input.trim()
  if (text === '') return false
  let url: URL
  try { url = new URL(text) } catch (_invalid) { return false }
  if (url.protocol !== 'http:') return false
  const host = url.hostname.toLowerCase()
  return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]'
}

/** Short provider name used in accessible names and token messages. */
function tokenName(ref: string): string {
  return ref === STT_TOKEN_REF ? 'STT' : 'TTS'
}

function credentialFailureNotice(error: RemoteFailure, action: 'save' | 'remove', ref: string): Notice {
  const params = { token: tokenName(ref) }
  if (error.code === 'remote-access/denied') {
    return { tone: 'error', key: 'settings.denied', detail: error.message }
  }
  if (action === 'save' && error.code === 'credential/rejected') {
    return { tone: 'error', key: 'settings.tokenRejected', params, detail: error.message }
  }
  return {
    tone: 'error',
    key: action === 'save' ? 'settings.tokenFailed' : 'settings.tokenRemoveFailed',
    params,
    detail: error.message,
  }
}

/** Build one atomic batch; empty text fields clear the user override so schema defaults apply. */
function buildOps(form: FormState, sttTimeoutMs: number, ttsTimeoutMs: number): SettingsPathOp[] {
  const textOp = (field: string, value: string): SettingsPathOp => {
    const text = value.trim()
    return text === ''
      ? { op: 'unset', path: [field] }
      : { op: 'set', path: [field], value: text }
  }
  const voices = [...new Set(
    form.ttsVoices.split(',').map(voice => voice.trim()).filter(voice => voice !== ''),
  )]
  const voicesOp: SettingsPathOp = voices.length === 0
    ? { op: 'unset', path: [CONFIG_FIELDS.ttsVoices] }
    : { op: 'set', path: [CONFIG_FIELDS.ttsVoices], value: voices }
  return [
    { op: 'set', path: [CONFIG_FIELDS.sttEnabled], value: form.sttEnabled },
    textOp(CONFIG_FIELDS.sttUrl, form.sttUrl),
    textOp(CONFIG_FIELDS.sttPath, form.sttPath),
    textOp(CONFIG_FIELDS.sttModel, form.sttModel),
    { op: 'set', path: [CONFIG_FIELDS.sttTimeoutMs], value: sttTimeoutMs },
    { op: 'set', path: [CONFIG_FIELDS.ttsEnabled], value: form.ttsEnabled },
    textOp(CONFIG_FIELDS.ttsUrl, form.ttsUrl),
    textOp(CONFIG_FIELDS.ttsPath, form.ttsPath),
    textOp(CONFIG_FIELDS.ttsModel, form.ttsModel),
    voicesOp,
    { op: 'set', path: [CONFIG_FIELDS.ttsTimeoutMs], value: ttsTimeoutMs },
  ]
}

function failureNotice(error: RemoteFailure, fallbackKey: string): Notice {
  if (error.code === 'remote-access/denied') return { tone: 'error', key: 'settings.denied' }
  if (error.code === 'settings/conflict') return { tone: 'error', key: 'settings.conflict' }
  if (error.code === 'settings/rejected') {
    return { tone: 'error', key: 'settings.rejected', params: { message: error.message } }
  }
  return { tone: 'error', key: fallbackKey, params: { message: error.message } }
}

type Translate = SettingsPanelProps['t']

/** Describe the configured HTTP STT provider's current readiness. */
function speechStatus(readiness: SpeechReadiness, t: Translate): StatusView {
  if (!readiness.connected || readiness.catalog === null) {
    return { tone: 'idle', text: t('settings.offline'), title: readiness.error ?? undefined }
  }
  const provider = readiness.catalog.providers.find(candidate => candidate.id === STT_PROVIDER_ID)
  if (provider === undefined) return { tone: 'error', text: t('settings.providerMissing') }
  if (readiness.catalog.selection.providerId !== STT_PROVIDER_ID) {
    return { tone: 'error', text: t('settings.providerNotSelected') }
  }
  const preparation = provider.preparation
  switch (preparation.phase) {
    case 'ready': return { tone: 'ready', text: t('settings.status.ready') }
    case 'standby': return { tone: 'ready', text: t('settings.status.standby') }
    case 'waking': return { tone: 'warn', text: t('settings.status.waking') }
    case 'failed': {
      // The provider message is a Host diagnostic and may be English; keep it
      // out of the visible localized status and expose it as a tooltip only.
      const title = preparation.message
      return { tone: 'error', text: t('settings.status.notReady'), title: title === '' ? undefined : title }
    }
    case 'unprepared':
    case 'cancelled': return { tone: 'warn', text: t('settings.status.unprepared') }
    case 'unavailable': return { tone: 'error', text: t('settings.status.unavailable') }
    default: return { tone: 'warn', text: t('settings.status.preparing') }
  }
}

/** Describe the configured read-aloud provider's readiness and voice list. */
function readAloudStatus(readiness: ReadAloudReadiness, t: Translate): StatusView {
  if (!readiness.connected || readiness.status === null) {
    return { tone: 'idle', text: t('settings.offline'), title: readiness.error ?? undefined }
  }
  const status = readiness.status
  if (status.synthesis === undefined) return { tone: 'error', text: t('settings.tts.providerMissing') }
  if (status.state === 'ready') return { tone: 'ready', text: t('settings.tts.ready') }
  if (status.state === 'sign-in-required') return { tone: 'warn', text: t('settings.tts.signIn') }
  return { tone: 'error', text: t('settings.tts.unavailable') }
}

function languageLabel(code: string, t: Translate): string {
  if (code === 'auto' || code === 'ru' || code === 'en') return t(`settings.language.${code}`)
  return code
}

function voiceLabel(code: string, t: Translate): string {
  if (code === 'default') return t('settings.voice.default')
  return code
}

/**
 * Render the ds-vox configuration form inside the plugin's bundle details.
 */
export function SettingsPanel(props: SettingsPanelProps) {
  const {
    describeSettings, mutateSettings, describeCredentials, setCredential, unsetCredential,
    configureSpeech, configureVoice, t,
  } = props
  const useReadiness = props.useReadiness as Selector<SpeechReadiness>
  const useReadAloud = props.useReadAloud as Selector<ReadAloudReadiness>
  const readiness = useReadiness(value => value)
  const readAloud = useReadAloud(value => value)
  const baseId = useId()
  const sttHeadingId = `${baseId}-stt`
  const ttsHeadingId = `${baseId}-tts`
  const catalog = readiness.catalog
  const synthesis = readAloud.status?.synthesis

  const [load, setLoad] = useState<LoadState>({ status: 'loading' })
  const [form, setForm] = useState<FormState>(emptyForm)
  const [saving, setSaving] = useState(false)
  const [saveNotice, setSaveNotice] = useState<Notice | null>(null)
  const [creds, setCreds] = useState<CredentialMap | null>(null)
  const [credError, setCredError] = useState<string | null>(null)
  const [tokenDraft, setTokenDraft] = useState<Record<string, string>>({})
  const [tokenBusy, setTokenBusy] = useState<string | null>(null)
  const [tokenNotice, setTokenNotice] = useState<(Notice & { readonly ref: string }) | null>(null)
  const [language, setLanguage] = useState('auto')
  const [languageBusy, setLanguageBusy] = useState(false)
  const [languageError, setLanguageError] = useState<string | null>(null)
  const [voice, setVoice] = useState('')
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [voiceError, setVoiceError] = useState<string | null>(null)

  const loadSettings = useCallback(async (): Promise<void> => {
    setLoad({ status: 'loading' })
    try {
      const result = await describeSettings()
      if (!result.ok) {
        setLoad({ status: 'error', message: result.error.message })
        return
      }
      const view = result.value.namespaces.find(item => item.ns === SETTINGS_NAMESPACE) ?? null
      setLoad({ status: 'ready', writable: result.value.writable, view })
      if (view !== null) setForm(formFromValue(view.value))
    } catch (error) {
      setLoad({ status: 'error', message: errorMessage(error) })
    }
  }, [describeSettings])

  const refreshCredentials = useCallback(async (): Promise<void> => {
    try {
      const result = await describeCredentials(TOKEN_REFS)
      if (result.ok) {
        setCreds(result.value)
        setCredError(null)
      } else {
        // Drop any stale configured/masked status so the rows show a
        // localized "could not check" state instead of an old answer.
        setCreds(null)
        setCredError(result.error.message)
      }
    } catch (error) {
      setCreds(null)
      setCredError(errorMessage(error))
    }
  }, [describeCredentials])

  useEffect(() => { void loadSettings() }, [loadSettings])
  useEffect(() => { void refreshCredentials() }, [refreshCredentials])

  const catalogLanguage = catalog?.selection.language
  useEffect(() => {
    if (catalogLanguage !== undefined) setLanguage(catalogLanguage)
  }, [catalogLanguage])

  const synthesisVoice = synthesis?.voice
  useEffect(() => {
    if (synthesisVoice !== undefined) setVoice(synthesisVoice)
  }, [synthesisVoice])

  const edit = useCallback((patch: Partial<FormState>): void => {
    setForm(previous => ({ ...previous, ...patch }))
    setSaveNotice(null)
  }, [])

  const save = useCallback(async (): Promise<void> => {
    if (load.status !== 'ready' || load.view === null || !load.writable || saving || tokenBusy !== null) return
    const sttTimeoutMs = parseTimeout(form.sttTimeout)
    const ttsTimeoutMs = parseTimeout(form.ttsTimeout)
    if (sttTimeoutMs === null || ttsTimeoutMs === null) {
      setSaveNotice({ tone: 'error', key: 'settings.invalidTimeout' })
      return
    }
    if (urlProblem(form.sttUrl) || urlProblem(form.ttsUrl)) {
      setSaveNotice({ tone: 'error', key: 'settings.invalidUrl' })
      return
    }
    const ops = buildOps(form, sttTimeoutMs, ttsTimeoutMs)
    setSaving(true)
    setSaveNotice(null)
    setTokenNotice(null)
    try {
      const result = await mutateSettings(SETTINGS_NAMESPACE, ops, load.view.revision)
      if (!result.ok && result.error.code === 'settings/conflict') {
        // A concurrent writer moved the revision. Never replay this write over
        // their changes: re-read the document, refresh the form and revision,
        // and let the user review the new values before saving again.
        let fresh: Awaited<ReturnType<typeof describeSettings>>
        try {
          fresh = await describeSettings()
        } catch (_unreachable) {
          setSaveNotice({ tone: 'error', key: 'settings.conflictReloadFailed' })
          return
        }
        if (!fresh.ok) {
          setSaveNotice({ tone: 'error', key: 'settings.conflictReloadFailed' })
          return
        }
        const view = fresh.value.namespaces.find(item => item.ns === SETTINGS_NAMESPACE) ?? null
        setLoad({ status: 'ready', writable: fresh.value.writable, view })
        if (view === null) return
        setForm(formFromValue(view.value))
        setSaveNotice({ tone: 'error', key: 'settings.conflict' })
        return
      }
      if (!result.ok) {
        setSaveNotice(failureNotice(result.error, 'settings.saveFailed'))
        return
      }
      setLoad({ status: 'ready', writable: true, view: result.value })
      setForm(formFromValue(result.value.value))

      // The settings are committed. The same main button also stores every
      // non-empty token draft; a token failure must never leave the main
      // notice claiming that everything was saved.
      const pendingTokens = Object.entries(tokenDraft).filter(([, value]) => value.trim() !== '')
      if (pendingTokens.length === 0) {
        setSaveNotice({ tone: 'ok', key: 'settings.saved' })
        return
      }
      const savedRefs: string[] = []
      const failures: { ref: string; message: string }[] = []
      for (const [ref, value] of pendingTokens) {
        try {
          const tokenResult = await setCredential(ref, value.trim())
          if (tokenResult.ok) savedRefs.push(ref)
          else failures.push({ ref, message: tokenResult.error.message })
        } catch (error) {
          failures.push({ ref, message: errorMessage(error) })
        }
      }
      if (savedRefs.length > 0) {
        setTokenDraft((previous) => {
          const next = { ...previous }
          for (const ref of savedRefs) next[ref] = ''
          return next
        })
      }
      await refreshCredentials()
      if (failures.length === 0) {
        setSaveNotice({ tone: 'ok', key: 'settings.savedWithTokens' })
        return
      }
      const first = failures[0]
      setSaveNotice({
        tone: 'error',
        key: 'settings.savedTokenFailed',
        params: { token: tokenName(first.ref) },
        detail: first.message,
      })
      setTokenNotice({
        ref: first.ref,
        tone: 'error',
        key: 'settings.tokenFailed',
        params: { token: tokenName(first.ref) },
        detail: first.message,
      })
    } catch (error) {
      setSaveNotice({ tone: 'error', key: 'settings.saveFailed', params: { message: errorMessage(error) } })
    } finally {
      setSaving(false)
    }
  }, [describeSettings, form, load, mutateSettings, refreshCredentials, saving, setCredential, tokenBusy, tokenDraft])

  const saveToken = useCallback(async (ref: string): Promise<void> => {
    const raw = tokenDraft[ref] ?? ''
    if (raw.trim() === '' || tokenBusy !== null || saving) return
    setTokenBusy(ref)
    setTokenNotice(null)
    try {
      const result = await setCredential(ref, raw.trim())
      if (!result.ok) {
        setTokenNotice({ ...credentialFailureNotice(result.error, 'save', ref), ref })
        return
      }
      setTokenDraft(previous => ({ ...previous, [ref]: '' }))
      setTokenNotice({ ref, tone: 'ok', key: 'settings.tokenSaved' })
      await refreshCredentials()
    } catch (error) {
      setTokenNotice({
        ref, tone: 'error', key: 'settings.tokenFailed',
        params: { token: tokenName(ref) }, detail: errorMessage(error),
      })
    } finally {
      setTokenBusy(null)
    }
  }, [refreshCredentials, saving, setCredential, tokenBusy, tokenDraft])

  const removeToken = useCallback(async (ref: string): Promise<void> => {
    if (tokenBusy !== null || saving) return
    setTokenBusy(ref)
    setTokenNotice(null)
    try {
      const result = await unsetCredential(ref)
      if (!result.ok) {
        setTokenNotice({ ...credentialFailureNotice(result.error, 'remove', ref), ref })
        return
      }
      setTokenNotice({ ref, tone: 'ok', key: 'settings.tokenRemoved' })
      await refreshCredentials()
    } catch (error) {
      setTokenNotice({
        ref, tone: 'error', key: 'settings.tokenRemoveFailed',
        params: { token: tokenName(ref) }, detail: errorMessage(error),
      })
    } finally {
      setTokenBusy(null)
    }
  }, [refreshCredentials, saving, unsetCredential, tokenBusy])

  const changeLanguage = useCallback(async (next: string): Promise<void> => {
    const previous = catalogLanguage ?? language
    setLanguage(next)
    setLanguageBusy(true)
    setLanguageError(null)
    try {
      const result = await configureSpeech({ language: next })
      if (!result.ok) {
        setLanguage(previous)
        setLanguageError(result.error.message)
      }
    } catch (error) {
      setLanguage(previous)
      setLanguageError(errorMessage(error))
    } finally {
      setLanguageBusy(false)
    }
  }, [catalogLanguage, configureSpeech, language])

  const changeVoice = useCallback(async (next: string): Promise<void> => {
    const previous = synthesisVoice ?? voice
    setVoice(next)
    setVoiceBusy(true)
    setVoiceError(null)
    try {
      const result = await configureVoice(next)
      if (!result.ok) {
        setVoice(previous)
        setVoiceError(result.error.message)
      }
    } catch (error) {
      setVoice(previous)
      setVoiceError(errorMessage(error))
    } finally {
      setVoiceBusy(false)
    }
  }, [configureVoice, synthesisVoice, voice])

  const tokenRow = (ref: string, info: CredentialInfo | undefined, inputId: string) => {
    const draft = tokenDraft[ref] ?? ''
    const busy = tokenBusy === ref
    const name = tokenName(ref)
    const tokenWritable = info?.writable !== false
    const disabled = busy || tokenBusy !== null || saving || !tokenWritable
    const configured = info?.configured === true
    const statusText = info === undefined
      ? (credError !== null ? t('settings.credentialsCheckFailed') : t('settings.tokenChecking'))
      : configured
        ? (typeof info.masked === 'string' && info.masked !== ''
          ? t('settings.tokenMasked', { masked: info.masked })
          : t('settings.tokenConfigured'))
        : t('settings.tokenUnconfigured')
    const notice = tokenNotice !== null && tokenNotice.ref === ref ? tokenNotice : null
    return (
      <div className="dsv-row" key={ref}>
        <label className="dsv-label" htmlFor={inputId}>{t('settings.tokenNamed', { name })}</label>
        <div className="dsv-control">
          <div className="dsv-token-line">
            <input
              id={inputId}
              className="dsv-input"
              type="password"
              value={draft}
              placeholder={configured ? t('settings.tokenKeep') : t('settings.tokenPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              onChange={(event) => {
                setTokenDraft(previous => ({ ...previous, [ref]: event.target.value }))
                setTokenNotice(null)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                void saveToken(ref)
              }}
            />
            <button
              type="button"
              className="dsv-btn dsv-btn-primary"
              aria-label={t('settings.tokenSaveFor', { name })}
              disabled={disabled || draft.trim() === ''}
              onClick={() => { void saveToken(ref) }}
            >
              {busy ? t('settings.saving') : t('settings.tokenSave')}
            </button>
            <button
              type="button"
              className="dsv-btn dsv-btn-outline"
              aria-label={t('settings.tokenRemoveFor', { name })}
              disabled={disabled || !configured}
              onClick={() => { void removeToken(ref) }}
            >
              {t('settings.tokenRemove')}
            </button>
          </div>
          <p className="dsv-token-status">
            <span className="dsv-dot" data-tone={configured ? 'ready' : 'idle'} aria-hidden="true" />
            {statusText}
          </p>
          <p className="dsv-hint">{t('settings.hint.credentials')}</p>
          {notice !== null && (
            <p className="dsv-msg" data-tone={notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'} title={notice.detail}>
              {t(notice.key, notice.params)}
            </p>
          )}
        </div>
      </div>
    )
  }

  const formReady = load.status === 'ready' && load.view !== null
  const writable = formReady && load.status === 'ready' && load.writable
  const editingDisabled = saving || !writable
  const sttStatus = speechStatus(readiness, t)
  const ttsStatus = readAloudStatus(readAloud, t)
  const languageValue = language
  const languageOptions = KNOWN_LANGUAGES.includes(languageValue) || languageValue === ''
    ? KNOWN_LANGUAGES : [languageValue, ...KNOWN_LANGUAGES]
  const shownVoice = voice !== '' ? voice : (synthesisVoice ?? '')
  const reportedVoices = synthesis?.voices ?? []
  const voiceOptions = [...new Set([
    ...reportedVoices,
    ...(shownVoice === '' ? [] : [shownVoice]),
  ])]

  return (
    <div className="dsv-root">
      <style>{STYLES}</style>
      {load.status === 'loading' && (
        <p className="dsv-hint" role="status">{t('settings.loading')}</p>
      )}
      {load.status === 'error' && (
        <div className="dsv-error-block" role="alert">
          <p className="dsv-msg" data-tone="error">{t('settings.loadFailed', { message: load.message })}</p>
          <button type="button" className="dsv-btn dsv-btn-outline" onClick={() => { void loadSettings() }}>
            {t('settings.retry')}
          </button>
        </div>
      )}
      {load.status === 'ready' && load.view === null && (
        <div className="dsv-error-block" role="alert">
          <p className="dsv-msg" data-tone="error">{t('settings.namespaceMissing')}</p>
          <button type="button" className="dsv-btn dsv-btn-outline" onClick={() => { void loadSettings() }}>
            {t('settings.retry')}
          </button>
        </div>
      )}
      {formReady && (
        <form className="dsv-settings" noValidate onSubmit={(event) => { event.preventDefault(); void save() }}>
          {load.status === 'ready' && !load.writable && (
            <p className="dsv-warn" role="status">{t('settings.readOnly')}</p>
          )}
          {credError !== null && (
            <div className="dsv-error-block" role="alert">
              <p className="dsv-msg" data-tone="error" title={credError}>{t('settings.credentialsCheckFailed')}</p>
              <button
                type="button"
                className="dsv-btn dsv-btn-outline"
                onClick={() => { setCredError(null); void refreshCredentials() }}
              >
                {t('settings.retry')}
              </button>
            </div>
          )}

          <section className="dsv-card" aria-labelledby={sttHeadingId}>
            <div className="dsv-card-head">
              <h3 id={sttHeadingId} className="dsv-card-title">{t('settings.section.stt')}</h3>
              <p className="dsv-status" role="status" title={sttStatus.title}>
                <span className="dsv-dot" data-tone={sttStatus.tone} aria-hidden="true" />
                {sttStatus.text}
              </p>
            </div>
            <div className="dsv-row">
              <span className="dsv-label" aria-hidden="true">{t('settings.enabled')}</span>
              <div className="dsv-control">
                <label className="dsv-check">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={form.sttEnabled}
                    disabled={editingDisabled}
                    aria-label={t('settings.enableStt')}
                    onChange={(event) => { edit({ sttEnabled: event.target.checked }) }}
                  />
                  <span>{form.sttEnabled ? t('settings.on') : t('settings.off')}</span>
                </label>
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-stt-url`}>{t('settings.url')}</label>
              <div className="dsv-control">
                <input
                  id={`${baseId}-stt-url`}
                  className="dsv-input"
                  type="url"
                  inputMode="url"
                  value={form.sttUrl}
                  placeholder={t('settings.urlPlaceholderStt')}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={editingDisabled}
                  onChange={(event) => { edit({ sttUrl: event.target.value }) }}
                />
                {insecureHttp(form.sttUrl) && (
                  <p className="dsv-warn" role="status">{t('settings.insecureHttp')}</p>
                )}
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-stt-path`}>{t('settings.path')}</label>
              <div className="dsv-control">
                <input
                  id={`${baseId}-stt-path`}
                  className="dsv-input"
                  type="text"
                  value={form.sttPath}
                  placeholder={DEFAULT_STT_PATH}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={editingDisabled}
                  onChange={(event) => { edit({ sttPath: event.target.value }) }}
                />
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-stt-model`}>{t('settings.modelOptional')}</label>
              <div className="dsv-control">
                <input
                  id={`${baseId}-stt-model`}
                  className="dsv-input"
                  type="text"
                  value={form.sttModel}
                  placeholder={DEFAULT_STT_MODEL}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={editingDisabled}
                  onChange={(event) => { edit({ sttModel: event.target.value }) }}
                />
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-stt-timeout`}>{t('settings.timeout')}</label>
              <div className="dsv-control">
                <input
                  id={`${baseId}-stt-timeout`}
                  className="dsv-input"
                  type="number"
                  min={MIN_TIMEOUT_MS}
                  max={MAX_TIMEOUT_MS}
                  step={1000}
                  value={form.sttTimeout}
                  disabled={editingDisabled}
                  onChange={(event) => { edit({ sttTimeout: event.target.value }) }}
                />
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-language`}>{t('settings.language')}</label>
              <div className="dsv-control">
                <select
                  id={`${baseId}-language`}
                  className="dsv-select"
                  value={languageValue}
                  disabled={languageBusy || catalog === null || !readiness.connected}
                  onChange={(event) => { void changeLanguage(event.target.value) }}
                >
                  {languageOptions.map(code => (
                    <option key={code} value={code}>{languageLabel(code, t)}</option>
                  ))}
                </select>
                <p className="dsv-hint">{t('settings.languageHint')}</p>
                {languageError !== null && (
                  <p className="dsv-msg" data-tone="error" role="alert">
                    {t('settings.languageFailed', { message: languageError })}
                  </p>
                )}
              </div>
            </div>
            {tokenRow(STT_TOKEN_REF, creds?.[STT_TOKEN_REF], `${baseId}-stt-token`)}
            <p className="dsv-hint">{t('settings.hint.stt')}</p>
          </section>

          <section className="dsv-card" aria-labelledby={ttsHeadingId}>
            <div className="dsv-card-head">
              <h3 id={ttsHeadingId} className="dsv-card-title">{t('settings.section.tts')}</h3>
              <p className="dsv-status" role="status" title={ttsStatus.title}>
                <span className="dsv-dot" data-tone={ttsStatus.tone} aria-hidden="true" />
                {ttsStatus.text}
              </p>
            </div>
            <div className="dsv-row">
              <span className="dsv-label" aria-hidden="true">{t('settings.enabled')}</span>
              <div className="dsv-control">
                <label className="dsv-check">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={form.ttsEnabled}
                    disabled={editingDisabled}
                    aria-label={t('settings.enableTts')}
                    onChange={(event) => { edit({ ttsEnabled: event.target.checked }) }}
                  />
                  <span>{form.ttsEnabled ? t('settings.on') : t('settings.off')}</span>
                </label>
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-tts-url`}>{t('settings.url')}</label>
              <div className="dsv-control">
                <input
                  id={`${baseId}-tts-url`}
                  className="dsv-input"
                  type="url"
                  inputMode="url"
                  value={form.ttsUrl}
                  placeholder={t('settings.urlPlaceholderTts')}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={editingDisabled}
                  onChange={(event) => { edit({ ttsUrl: event.target.value }) }}
                />
                {insecureHttp(form.ttsUrl) && (
                  <p className="dsv-warn" role="status">{t('settings.insecureHttp')}</p>
                )}
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-tts-path`}>{t('settings.path')}</label>
              <div className="dsv-control">
                <input
                  id={`${baseId}-tts-path`}
                  className="dsv-input"
                  type="text"
                  value={form.ttsPath}
                  placeholder={DEFAULT_TTS_PATH}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={editingDisabled}
                  onChange={(event) => { edit({ ttsPath: event.target.value }) }}
                />
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-tts-model`}>{t('settings.model')}</label>
              <div className="dsv-control">
                <input
                  id={`${baseId}-tts-model`}
                  className="dsv-input"
                  type="text"
                  value={form.ttsModel}
                  placeholder={DEFAULT_TTS_MODEL}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={editingDisabled}
                  onChange={(event) => { edit({ ttsModel: event.target.value }) }}
                />
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-tts-timeout`}>{t('settings.timeout')}</label>
              <div className="dsv-control">
                <input
                  id={`${baseId}-tts-timeout`}
                  className="dsv-input"
                  type="number"
                  min={MIN_TIMEOUT_MS}
                  max={MAX_TIMEOUT_MS}
                  step={1000}
                  value={form.ttsTimeout}
                  disabled={editingDisabled}
                  onChange={(event) => { edit({ ttsTimeout: event.target.value }) }}
                />
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-tts-voices`}>{t('settings.voices')}</label>
              <div className="dsv-control">
                <input
                  id={`${baseId}-tts-voices`}
                  className="dsv-input"
                  type="text"
                  value={form.ttsVoices}
                  placeholder={DEFAULT_TTS_VOICES.join(', ')}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={editingDisabled}
                  onChange={(event) => { edit({ ttsVoices: event.target.value }) }}
                />
                <p className="dsv-hint">{t('settings.voicesHint')}</p>
              </div>
            </div>
            <div className="dsv-row">
              <label className="dsv-label" htmlFor={`${baseId}-voice`}>{t('settings.voice')}</label>
              <div className="dsv-control">
                <select
                  id={`${baseId}-voice`}
                  className="dsv-select"
                  value={synthesis === undefined && shownVoice === '' ? '' : shownVoice}
                  disabled={voiceBusy || synthesis === undefined}
                  onChange={(event) => { void changeVoice(event.target.value) }}
                >
                  {synthesis === undefined && <option value="">—</option>}
                  {voiceOptions.map(code => (
                    <option key={code} value={code}>{voiceLabel(code, t)}</option>
                  ))}
                </select>
                {synthesis === undefined && <p className="dsv-hint">{t('settings.voiceUnavailable')}</p>}
                {voiceError !== null && (
                  <p className="dsv-msg" data-tone="error" role="alert">
                    {t('settings.voiceFailed', { message: voiceError })}
                  </p>
                )}
              </div>
            </div>
            {tokenRow(TTS_TOKEN_REF, creds?.[TTS_TOKEN_REF], `${baseId}-tts-token`)}
            <p className="dsv-hint">{t('settings.hint.tts')}</p>
          </section>

          <div className="dsv-footer">
            <button
              type="submit"
              className="dsv-btn dsv-btn-primary"
              disabled={editingDisabled || tokenBusy !== null}
              aria-busy={saving}
            >
              {saving ? t('settings.saving') : t('settings.save')}
            </button>
            {saveNotice !== null && (
              <p
                className="dsv-msg"
                data-tone={saveNotice.tone}
                role={saveNotice.tone === 'error' ? 'alert' : 'status'}
                title={saveNotice.detail}
              >
                {t(saveNotice.key, saveNotice.params)}
              </p>
            )}
          </div>
          <p className="dsv-hint">{t('settings.hint.saveIncludesTokens')}</p>
        </form>
      )}
    </div>
  )
}
