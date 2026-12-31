/**
 * Per-message read-aloud control and the Session-bound guard that owns the
 * shared audio reader's lifetime.
 */
import { useCallback, useSyncExternalStore } from 'react'
import type { MessageReader } from './read-aloud-reader.ts'
import { STYLES } from './styles.ts'

interface ReadAloudRowProps {
  readonly sessionId: string
  readonly node: { readonly data: { readonly messageId: string } }
  readonly toggle: (messageId: string) => void
  readonly readerState: { getSnapshot(): any; subscribe(listener: () => void): () => void }
  readonly useReadAloud: <S>(selector: (state: any) => S) => S
  readonly useAccess?: (action: string) => boolean
  readonly t: (key: string, params?: Record<string, unknown>) => string
}

function SpeakerIcon({ active }: { active: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 9.5h3.2L13 5.6v12.8l-4.8-3.9H5z" />
      {active
        ? <><path d="M16.2 9.2a4 4 0 0 1 0 5.6" /><path d="M18.9 6.6a7.6 7.6 0 0 1 0 10.8" /></>
        : <path d="M16.4 9.5a3.7 3.7 0 0 1 0 5" />}
    </svg>
  )
}

/**
 * One compact speaker action beneath one durable assistant message. The row is
 * suppressed while TTS is unavailable, and stays visible while its message is
 * being read so the same click can stop playback.
 */
export function ReadAloudRow({
  node, toggle, readerState, useReadAloud, useAccess, t,
}: ReadAloudRowProps) {
  const allowed = typeof useAccess === 'function' ? useAccess('readAloud/synthesize') : true
  const ready = useReadAloud((state: any) => state.status?.state === 'ready')
  const messageId = node.data.messageId
  // Subscribe directly so every reader phase change re-renders this row, even
  // when several rows share one store.
  const state = useSyncExternalStore(readerState.subscribe, readerState.getSnapshot)
  const phase = state.reading?.messageId === messageId
    ? state.reading.phase as 'loading' | 'playing'
    : undefined
  const notice = state.notice?.messageId === messageId ? state.notice : null
  const onToggle = useCallback((): void => { toggle(messageId) }, [toggle, messageId])
  if (!allowed || (!ready && phase === undefined)) return null

  const label = phase === undefined ? t('readAloud') : t('readAloud.stop')
  return (
    <>
      <style>{STYLES}</style>
      <div className="dsv-read-row" data-ds-vox-read={phase ?? 'idle'}>
        <button
          type="button"
          className="dsv-read-btn"
          aria-label={label}
          title={label}
          data-read-aloud={phase ?? 'idle'}
          data-action-ongoing={phase === undefined ? undefined : ''}
          onClick={onToggle}
        >
          <SpeakerIcon active={phase !== undefined} />
          <span>{label}</span>
          {phase !== undefined && (
            <span className="dsv-read-bars" aria-hidden="true"><i /><i /><i /><i /></span>
          )}
        </button>
        {notice !== null && phase === undefined && (
          <span
            className="dsv-read-error"
            role="alert"
            title={typeof notice.detail === 'string' ? notice.detail : undefined}
          >
            {notice.kind === 'no-text' ? t('readAloud.noText') : t('readAloud.error')}
          </span>
        )}
      </div>
    </>
  )
}

/**
 * Create the always-visible stop control for the composer toolbar. One reader
 * serves every Session, so this button remains reachable after scrolling any
 * message out of view and after switching to another Session.
 */
export function createStopReadingButton(reader: MessageReader) {
  return function StopReadingButton({ t }: { readonly t: (key: string) => string }) {
    const state = useSyncExternalStore(reader.state.subscribe, reader.state.getSnapshot)
    if (state.reading === null) return null
    const label = t('stopPlayback')
    return (
      <>
        <style>{STYLES}</style>
        <button
          type="button"
          className="dsv-global-stop"
          aria-label={label}
          title={label}
          onClick={() => { reader.stop() }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" />
          </svg>
          <span>{label}</span>
        </button>
      </>
    )
  }
}
