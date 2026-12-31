/**
 * Snapshot stores and reconnecting mirrors of the Host-owned speech and read-aloud streams.
 *
 * The DSH slot runtime binds each store exposed through an entry's `inject.hooks`
 * compartment into a `use<Name>` selector hook, so the stores follow the same
 * getSnapshot/subscribe contract as the official UI plugins.
 */
import type {
  ReadAloudReadiness, ReadAloudStatus, SnapshotStore, SpeechCatalog, SpeechReadiness,
} from './types.ts'

/** Minimal Cordis client scope surface needed by the observers. */
export interface EffectScope {
  effect(setup: () => (() => void | Promise<void>) | void, label?: string): void
}

/** Generated stream sources whose namespaces are mounted on the Client remote service. */
export interface ObservingRemote {
  speech: { follow(signal: AbortSignal): AsyncIterable<SpeechCatalog> }
  readAloud: { follow(signal: AbortSignal): AsyncIterable<ReadAloudStatus> }
}

/**
 * Create the small observable store expected by the Slot runtime.
 * @param initial - first snapshot.
 * @returns a store that notifies subscribers only when the snapshot identity changes.
 */
export function createSnapshotStore<T>(initial: T): SnapshotStore<T> & { set(next: T): void } {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      if (Object.is(snapshot, next)) return
      snapshot = next
      for (const listener of [...listeners]) {
        try { listener() } catch (error) { console.error('ds-vox: store listener failed', error) }
      }
    },
  }
}

/**
 * Human-readable text of an unknown failure.
 * @param error - anything thrown or returned as a Remote failure.
 * @returns its message, or the stringified value.
 */
export function errorMessage(error: unknown): string {
  if (error !== null && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message !== '') return message
  }
  return String(error)
}

interface Follower {
  dispose(): Promise<void>
}

/**
 * Consume one generated Host stream, publishing every item and reopening the
 * stream after a normal end or a carrier failure until it is disposed.
 * @param options - stream opener, value/error callbacks, and retry delay.
 * @returns a disposer that aborts the stream and waits for its consumer loop.
 */
function followStream<T>(options: {
  open: (signal: AbortSignal) => AsyncIterable<T>
  onValue: (value: T) => void
  onDown: (error: unknown) => void
  retryMs?: number
}): Follower {
  const lifetime = new AbortController()
  let disposed = false
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
    if (disposed) { resolve(); return }
    const done = (): void => {
      clearTimeout(timer)
      lifetime.signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    lifetime.signal.addEventListener('abort', done, { once: true })
  })
  // The iterator of the current generation, closed explicitly on disposal so
  // the carrier cannot wait for a signal that a misbehaving transport ignores.
  let active: AsyncIterator<T> | undefined
  const loop = (async () => {
    // Each iteration is one generation: iterate to its end, report the loss,
    // wait, and open a fresh generation until the plugin is disposed.
    while (!disposed) {
      let failed = false
      const iterator = options.open(lifetime.signal)[Symbol.asyncIterator]()
      active = iterator
      try {
        while (!disposed) {
          const step = await iterator.next()
          if (disposed || step.done === true) break
          options.onValue(step.value)
        }
      } catch (error) {
        if (!disposed) {
          failed = true
          options.onDown(error)
        }
      } finally {
        if (active === iterator) active = undefined
        try { await iterator.return?.() } catch (error) { console.error('ds-vox: stream iterator cleanup failed', error) }
      }
      if (disposed) break
      if (!failed) options.onDown(new Error('Host stream ended'))
      await sleep(options.retryMs ?? 1500)
    }
  })()
  return {
    dispose: async () => {
      disposed = true
      lifetime.abort()
      const iterator = active
      if (iterator?.return !== undefined) {
        try { void Promise.resolve(iterator.return()).catch(() => undefined) } catch (error) {
          console.error('ds-vox: stream iterator close failed', error)
        }
      }
      try { await loop } catch (error) { console.error('ds-vox: stream follower failed', error) }
    },
  }
}

/**
 * Follow `speech/follow` once per plugin instance; independent of Sessions and pages.
 * @param scope - plugin scope that owns the observation.
 * @param remote - mounted Client remotes.
 * @returns the shared readiness snapshot.
 */
export function observeSpeech(
  scope: EffectScope,
  remote: ObservingRemote,
): SnapshotStore<SpeechReadiness> & { set(next: SpeechReadiness): void } {
  const state = createSnapshotStore<SpeechReadiness>({ catalog: null, connected: false, error: null })
  const follower = followStream<SpeechCatalog>({
    open: signal => remote.speech.follow(signal),
    onValue: catalog => { state.set({ catalog, connected: true, error: null }) },
    onDown: (error) => {
      const previous = state.getSnapshot()
      const message = errorMessage(error)
      if (!previous.connected && previous.error === message) return
      state.set({ ...previous, connected: false, error: message })
    },
  })
  scope.effect(() => () => follower.dispose(), 'ds-vox: speech readiness')
  return state
}

/**
 * Follow `readAloud/follow` once per plugin instance; independent of Sessions and pages.
 * @param scope - plugin scope that owns the observation.
 * @param remote - mounted Client remotes.
 * @returns the shared read-aloud readiness snapshot.
 */
export function observeReadAloud(
  scope: EffectScope,
  remote: ObservingRemote,
): SnapshotStore<ReadAloudReadiness> & { set(next: ReadAloudReadiness): void } {
  const state = createSnapshotStore<ReadAloudReadiness>({ status: null, connected: false, error: null })
  const follower = followStream<ReadAloudStatus>({
    open: signal => remote.readAloud.follow(signal),
    onValue: status => { state.set({ status, connected: true, error: null }) },
    onDown: (error) => {
      const previous = state.getSnapshot()
      const message = errorMessage(error)
      if (!previous.connected && previous.error === message) return
      state.set({ ...previous, connected: false, error: message })
    },
  })
  scope.effect(() => () => follower.dispose(), 'ds-vox: read-aloud status')
  return state
}
