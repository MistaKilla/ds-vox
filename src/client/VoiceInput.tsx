/** Click-to-record microphone activity; transcripts stay in the original Session draft. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { STT_PROVIDER_ID } from '../shared/contract.ts'
import { audioBase64, Recording, RecordingError } from './audio.ts'
import { errorMessage } from './stores.ts'
import { STYLES } from './styles.ts'
import type {
  RemoteFailure, TokenSpan, TranscriptionRequest, VoiceInputProps,
} from './types.ts'

/** Recording states shown in the composer tool row. */
type Phase = 'idle' | 'requesting' | 'recording' | 'transcribing' | 'feedback'

/** One microphone operation and the draft insertion point captured before capture starts. */
interface ActiveRecording {
  readonly capture: Recording
  readonly abort: AbortController
  readonly span: TokenSpan
  readonly language: string
  readonly maxAudioBytes: number
  readonly maxDurationSeconds: number
  phase: 'requesting' | 'recording' | 'transcribing'
  startedAt: number
  timer?: ReturnType<typeof setTimeout> | undefined
}

/** Provider phases in which the Host accepts a recording immediately. */
const RECORDABLE_PHASES: ReadonlySet<string> = new Set(['ready', 'standby', 'waking'])

/** A localized message descriptor, translated at render time so a locale switch refreshes it. */
interface Notice {
  readonly key: string
  readonly params?: Record<string, unknown>
  /** Raw Host/browser diagnostic shown only as a tooltip, never inside the localized sentence. */
  readonly detail?: string
}

/** Hook fallback used when the session scope supplies no access hook. */
const denyAccess = (): boolean => false

async function disposeRecording(capture: Recording): Promise<void> {
  try { await capture.dispose() } catch (_error) {
    // Tracks stop before AudioContext.close(); a close failure must not hide the recording result.
  }
}

function recordingFailure(failure: unknown): Notice {
  if (failure instanceof RecordingError) {
    switch (failure.kind) {
      case 'permission': return { key: 'error.permission' }
      case 'unavailable': return { key: 'error.unavailable' }
      case 'empty': return { key: 'error.empty' }
      case 'interrupted': return { key: 'error.interrupted' }
      case 'deviceMissing': return { key: 'error.deviceMissing' }
      case 'cancelled': return { key: 'error.cancelled' }
    }
  }
  if (failure instanceof DOMException && failure.name === 'AbortError') return { key: 'error.cancelled' }
  return { key: 'error.generic', detail: errorMessage(failure) }
}

/** Localized branches for the stable failure codes the speech subsystem may attach. */
function codedTranscriptionFailure(code: string): Notice | undefined {
  switch (code) {
    case 'timeout': return { key: 'error.timeout' }
    case 'service-unavailable': return { key: 'error.serviceUnavailable' }
    case 'service-error': return { key: 'error.serviceError' }
    case 'invalid-audio': return { key: 'error.invalidAudio' }
    case 'rate-limited': return { key: 'error.rateLimited' }
    case 'quota-exceeded': return { key: 'error.quotaExceeded' }
    case 'sign-in-required': return { key: 'error.signInRequired' }
    case 'api-key-invalid': return { key: 'error.tokenRejected' }
    default: return undefined
  }
}

/**
 * Classify the plain Error that the HTTP STT provider throws. The speech API
 * carries it as `details.reason` without a failure code, so the stable Host
 * message prefixes are the only reliable signal. The raw text is never shown.
 */
function reasonTranscriptionFailure(reason: string): Notice {
  const text = reason.toLowerCase()
  if (/timed out|\btimeout\b/.test(text)) return { key: 'error.timeout' }
  if (/disabled in ds-vox settings/.test(text)) return { key: 'error.disabled' }
  if (/rejected the access token|unauthori[sz]ed|forbidden|api.?key|http (401|403)\b/.test(text)) {
    return { key: 'error.tokenRejected' }
  }
  if (/invalid json|no text|invalid response|unexpected response|empty response|missing text/.test(text)) {
    return { key: 'error.invalidResponse' }
  }
  if (/invalid audio|invalid wav|unsupported wav|empty audio|audio is invalid|audio must|audio exceeds/.test(text)) {
    return { key: 'error.invalidAudio' }
  }
  const status = /http (\d{3})\b/.exec(text)
  if (status !== null) return { key: 'error.http', params: { status: status[1] } }
  if (/request failed|fetch failed|econnrefused|econnreset|enotfound|eai_again|getaddrinfo|network|socket|unreachable|failed to fetch/.test(text)) {
    return { key: 'error.network' }
  }
  if (/endpoint base url|not a valid url|must use http or https|put access tokens|endpoint path|query or fragment/.test(text)) {
    return { key: 'error.config' }
  }
  return { key: 'error.transcribe' }
}

function transcriptionFailure(failure: RemoteFailure): Notice {
  if (failure.code === 'remote-access/denied') return { key: 'error.accessDenied' }
  if (failure.code === 'speech/invalid-audio') return { key: 'error.invalidAudio' }
  const details = failure.details
  const record = details !== null && typeof details === 'object'
    ? details as { code?: unknown; reason?: unknown } : {}
  if (typeof record.code === 'string') {
    const coded = codedTranscriptionFailure(record.code)
    if (coded !== undefined) return coded
  }
  const reason = typeof record.reason === 'string' && record.reason !== '' ? record.reason : failure.message
  return reasonTranscriptionFailure(reason)
}

function formatTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`
}

function MicrophoneIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3" />
      <path d="M8.5 21h7" />
    </svg>
  )
}

function StopIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" />
    </svg>
  )
}

function CloseIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  )
}

/** Five threshold bars fed by the live RMS level of the microphone. */
function LevelMeter({ level, label }: { level: number; label: string }) {
  const thresholds = [0.08, 0.22, 0.4, 0.6, 0.8]
  return (
    <span className="dsv-bars" role="img" aria-label={label}>
      {thresholds.map((threshold, index) => (
        <span key={index} className="dsv-bar" data-active={level >= threshold ? 'true' : 'false'} />
      ))}
    </span>
  )
}

/**
 * Render the compact microphone trigger, or the expanded capture/transcribe/feedback row.
 * The trigger exists only while the Host reports `vox-stt-http` ready, the session
 * grants `speech/transcribe`, and a Session is present.
 */
export function VoiceInput(props: VoiceInputProps) {
  const {
    sessionId, locked = false, onActiveChange, inputActions, transcribe, useReadiness, t,
  } = props
  const readiness = useReadiness(value => value)
  const accessHook = props.useAccess ?? denyAccess
  const allowed = accessHook('speech/transcribe') !== false
  const catalog = readiness.catalog
  const provider = catalog?.providers.find(candidate => candidate.id === STT_PROVIDER_ID)
  const providerPhase = provider?.preparation.phase
  const ready = readiness.connected && provider !== undefined && providerPhase !== undefined
    && RECORDABLE_PHASES.has(providerPhase)
  const hasSession = typeof sessionId === 'string' && sessionId !== ''
  const usable = ready && allowed && hasSession

  const [phase, setPhase] = useState<Phase>('idle')
  const [message, setMessage] = useState<Notice | null>(null)
  const [pending, setPending] = useState('')
  const [level, setLevel] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const current = useRef<ActiveRecording | undefined>(undefined)
  const generation = useRef(0)
  const expanded = phase !== 'idle'

  useLayoutEffect(() => {
    onActiveChange(expanded)
    return () => { onActiveChange(false) }
  }, [expanded, onActiveChange])

  const cancel = useCallback((): void => {
    generation.current++
    const active = current.current
    current.current = undefined
    if (active) {
      if (active.timer !== undefined) clearTimeout(active.timer)
      active.abort.abort()
      void disposeRecording(active.capture)
    }
    setPending('')
    setMessage(null)
    setLevel(0)
    setElapsed(0)
    setPhase('idle')
  }, [])

  // Ending a Session, unmounting, or hiding the page releases the microphone.
  useEffect(() => {
    setPending('')
    setMessage(null)
    setLevel(0)
    setElapsed(0)
    setPhase('idle')
    const blur = (): void => { if (current.current?.phase === 'recording') cancel() }
    const visibility = (): void => {
      if (document.hidden && current.current && current.current.phase !== 'transcribing') cancel()
    }
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', visibility)
      cancel()
    }
  }, [cancel, sessionId])

  const dismissFeedback = useCallback((): void => {
    setPending('')
    setMessage(null)
    setPhase('idle')
  }, [])

  // Escape releases an active microphone or dismisses a feedback/conflict row.
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (current.current) {
        event.preventDefault()
        cancel()
        return
      }
      if (phase === 'feedback') {
        event.preventDefault()
        dismissFeedback()
      }
    }
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('keydown', escape) }
  }, [cancel, dismissFeedback, phase])

  useEffect(() => {
    if (phase !== 'recording') {
      setLevel(0)
      return undefined
    }
    // The RMS meter is sampled at about 12 Hz; elapsed seconds share the same timer.
    const timer = setInterval(() => {
      const active = current.current
      if (!active) return
      const amplitude = active.capture.amplitude()
      setLevel(Math.min(1, Math.pow(Math.max(0, amplitude) * 9, 0.7)))
      setElapsed(Math.max(0, Math.floor((Date.now() - active.startedAt) / 1000)))
    }, 80)
    return () => { clearInterval(timer) }
  }, [phase])

  const feedback = useCallback((notice: Notice): void => {
    setMessage(notice)
    setPhase('feedback')
  }, [])

  const finish = useCallback(async (): Promise<void> => {
    const active = current.current
    if (!active || active.phase !== 'recording') return
    active.phase = 'transcribing'
    const run = generation.current
    if (active.timer !== undefined) clearTimeout(active.timer)
    active.timer = undefined
    setPhase('transcribing')
    try {
      const audio = await active.capture.stop(active.maxDurationSeconds)
      if (run !== generation.current) return
      if (audio.byteLength > active.maxAudioBytes) {
        feedback({ key: 'error.tooLarge' })
        return
      }
      const request: TranscriptionRequest = {
        audioBase64: audioBase64(audio),
        providerId: STT_PROVIDER_ID,
        language: active.language,
      }
      const result = await transcribe(request, active.abort.signal)
      if (run !== generation.current) return
      if (!result.ok) {
        feedback(transcriptionFailure(result.error))
        return
      }
      const text = result.value.text.trim()
      if (text === '') {
        feedback({ key: 'error.emptyTranscript' })
        return
      }
      if (!inputActions.insertText(text, active.span)) {
        // The user edited the draft while the Host was transcribing. Keep the
        // text available so it can be inserted at the current caret instead.
        setPending(text)
        feedback({ key: 'error.conflict' })
        return
      }
      setPhase('idle')
    } catch (failure) {
      await disposeRecording(active.capture)
      if (run === generation.current) feedback(recordingFailure(failure))
    } finally {
      if (run === generation.current) current.current = undefined
    }
  }, [feedback, inputActions, transcribe])

  const start = useCallback(async (): Promise<void> => {
    if (!catalog || !usable || locked || current.current) return
    const run = ++generation.current
    const active: ActiveRecording = {
      capture: new Recording(() => undefined),
      abort: new AbortController(),
      span: inputActions.captureInsertion(),
      language: catalog.selection.language,
      maxAudioBytes: typeof catalog.maxAudioBytes === 'number' && catalog.maxAudioBytes > 0
        ? catalog.maxAudioBytes : 8 * 1024 * 1024,
      maxDurationSeconds: typeof catalog.maxDurationSeconds === 'number' && catalog.maxDurationSeconds > 0
        ? catalog.maxDurationSeconds : 300,
      phase: 'requesting',
      startedAt: Date.now(),
    }
    current.current = active
    setPending('')
    setMessage(null)
    setLevel(0)
    setElapsed(0)
    setPhase('requesting')
    try {
      await active.capture.start((failure) => {
        if (run !== generation.current || current.current !== active || active.phase === 'transcribing') return
        current.current = undefined
        if (active.timer !== undefined) clearTimeout(active.timer)
        active.abort.abort()
        void disposeRecording(active.capture)
        feedback(recordingFailure(failure))
      })
      if (run !== generation.current || current.current !== active) return
      active.phase = 'recording'
      active.startedAt = Date.now()
      setPhase('recording')
      active.timer = setTimeout(() => { void finish() }, active.maxDurationSeconds * 1000)
    } catch (failure) {
      await disposeRecording(active.capture)
      if (run === generation.current) {
        current.current = undefined
        feedback(recordingFailure(failure))
      }
    }
  }, [catalog, feedback, finish, inputActions, locked, usable])

  const keepFocus = useCallback((event: MouseEvent<HTMLButtonElement>): void => { event.preventDefault() }, [])
  const stopNow = useCallback((): void => { void finish() }, [finish])
  const retry = useCallback((): void => { void start() }, [start])
  const insertPending = useCallback((): void => {
    if (pending === '') return
    if (inputActions.insertText(pending, inputActions.captureInsertion())) {
      setPending('')
      setMessage(null)
      setPhase('idle')
    }
  }, [inputActions, pending])

  if (!expanded) {
    if (!usable) return null
    return (
      <>
        <style>{STYLES}</style>
        <span className="dsv-trigger-anchor">
          <button
            type="button"
            className="dsv-icon-btn"
            aria-label={t('record')}
            title={t('record')}
            disabled={locked}
            onMouseDown={keepFocus}
            onClick={() => { void start() }}
          >
            <MicrophoneIcon />
          </button>
        </span>
      </>
    )
  }

  const messageText = message === null ? '' : t(message.key, message.params)
  const messageTitle = messageText === '' || message?.detail === undefined ? messageText : `${messageText} — ${message.detail}`
  const dismissLabel = pending !== '' ? t('discardTranscript') : t('cancel')
  return (
    <div className="dsv-record-row" data-voice-activity={phase}>
      <style>{STYLES}</style>
      <button
        type="button"
        className="dsv-icon-btn dsv-record-round"
        aria-label={dismissLabel}
        title={dismissLabel}
        onClick={cancel}
        onMouseDown={keepFocus}
      >
        <CloseIcon />
      </button>
      {(phase === 'requesting' || phase === 'transcribing') && (
        <span className="dsv-record-status" role="status" aria-live="polite">
          <span className="dsv-spinner" aria-hidden="true" />
          <span className="dsv-record-text">{t(phase)}</span>
        </span>
      )}
      {phase === 'recording' && (
        <span className="dsv-record-status" role="status" aria-live="polite">
          <LevelMeter level={level} label={t('level')} />
          <span className="dsv-record-text">{t('recording')}</span>
          <span className="dsv-record-time" aria-hidden="true">{formatTime(elapsed)}</span>
        </span>
      )}
      {phase === 'feedback' && (
        <span className="dsv-record-msg" data-tone="error" role="alert" title={messageTitle}>{messageText}</span>
      )}
      {phase === 'recording' && (
        <button
          type="button"
          className="dsv-icon-btn dsv-record-round"
          aria-label={t('stop')}
          title={t('stop')}
          onClick={stopNow}
          onMouseDown={keepFocus}
        >
          <StopIcon />
        </button>
      )}
      {phase === 'feedback' && (pending !== ''
        ? (
          <button type="button" className="dsv-btn dsv-btn-outline" onMouseDown={keepFocus} onClick={insertPending}>
            {t('insert')}
          </button>
        )
        : (
          <button
            type="button"
            className="dsv-icon-btn dsv-record-round"
            aria-label={t('retry')}
            title={t('retry')}
            disabled={!usable || locked}
            onMouseDown={keepFocus}
            onClick={retry}
          >
            <MicrophoneIcon />
          </button>
        ))}
    </div>
  )
}
