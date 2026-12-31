/**
 * One message at a time reading through DSH's readAloud Remote, with gapless
 * Web Audio playback of the streamed PCM frames.
 *
 * Adapted from @deepseek-ai/dsh-client-ui-read-aloud@0.4.0-rc.1
 * (src/client/reader.ts and src/client/player.ts), Copyright (c) 2026 DeepSeek,
 * MIT. Local changes: one message per click always starts at the beginning,
 * there is no retained resume point, errors are kept inline with the control,
 * and state is owned by this plugin rather than by the official message action.
 */
import { createSnapshotStore, errorMessage } from './stores.ts'
import type { SnapshotStore } from './types.ts'

/** A durable assistant message in the viewed Session. */
export interface ReadTarget {
  readonly sessionId: string
  readonly messageId: string
}

/** One segment of the Host's reading plan. */
export interface PlanSegment {
  readonly start: number
  readonly end: number
}

/** The Host plan for one message. */
export interface ReadingPlan {
  readonly seq: number
  readonly segments: readonly PlanSegment[]
  readonly dispatchBelowMs: number
  readonly sampleRate: number
  readonly voice: string
}

/** Input for one segment synthesis request. */
export interface SegmentRequest extends ReadTarget {
  readonly seq: number
  readonly voice: string
  readonly start: number
  readonly end: number
}

/** One frame of base64 PCM from the read-aloud Remote. */
export interface AudioFrame {
  readonly pcm: string
}

/** The latest unseen failure for a message. */
export interface ReadNotice extends ReadTarget {
  readonly seq: number
  readonly kind: 'failed' | 'no-text'
  readonly detail?: string
}

/** Shared state consumed by every per-message control. */
export interface ReaderState {
  readonly reading: (ReadTarget & { readonly phase: 'loading' | 'playing' }) | null
  readonly notice: ReadNotice | null
}

/** Gapless PCM output. */
export interface PcmPlayer {
  enqueue(pcm: Uint8Array, sampleRate: number): void
  bufferedSeconds(): number
  close(): void
}

/** Host calls and browser audio supplied to the reader. */
export interface ReaderPorts {
  plan(target: ReadTarget, signal: AbortSignal): Promise<ReadingPlan>
  synthesize(request: SegmentRequest, signal: AbortSignal): AsyncIterable<AudioFrame>
  createPlayer(): PcmPlayer
}

interface Run {
  readonly target: ReadTarget
  readonly abort: AbortController
  readonly player: PcmPlayer
  drain?: ReturnType<typeof setTimeout>
  closing?: true
}

interface Failure {
  readonly kind: 'failed' | 'no-text'
  readonly detail?: string
}

const SLACK_MS = 20

const sameTarget = (left: ReadTarget, right: ReadTarget): boolean =>
  left.sessionId === right.sessionId && left.messageId === right.messageId

function samples(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** State machine for reading durable assistant messages in the current Session. */
export class MessageReader {
  readonly state: SnapshotStore<ReaderState> & { set(next: ReaderState): void } =
    createSnapshotStore<ReaderState>({ reading: null, notice: null })

  private current: Run | undefined
  private notices = 0

  constructor(private readonly ports: ReaderPorts) {}

  /** Start the message (always from its first segment) or stop it when it is already reading. */
  toggle(target: ReadTarget): void {
    const active = this.current
    if (active !== undefined && sameTarget(active.target, target)) {
      this.stop()
      return
    }
    this.stop()
    let player: PcmPlayer
    try {
      player = this.ports.createPlayer()
    } catch (error) {
      this.notice(target, { kind: 'failed', detail: errorMessage(error) })
      return
    }
    const run: Run = { target, abort: new AbortController(), player }
    this.current = run
    this.state.set({ reading: { ...target, phase: 'loading' }, notice: null })
    void this.read(run)
  }

  /** Stop the active reading without reporting an error. */
  stop(): void {
    const run = this.current
    if (run === undefined) return
    this.release(run)
    const state = this.state.getSnapshot()
    this.state.set({ ...state, reading: null })
  }

  /** Stop reading when its Session leaves the screen and clear that Session's notice. */
  leave(sessionId: string): void {
    if (this.current?.target.sessionId === sessionId) this.stop()
    const state = this.state.getSnapshot()
    if (state.notice?.sessionId === sessionId) this.state.set({ ...state, notice: null })
  }

  /** Stop and forget all reading state when the plugin unloads. */
  dispose(): void {
    this.stop()
    this.state.set({ reading: null, notice: null })
  }

  private notice(target: ReadTarget, failure: Failure): void {
    this.state.set({
      reading: null,
      notice: {
        ...target,
        seq: ++this.notices,
        kind: failure.kind,
        ...(failure.detail === undefined ? {} : { detail: failure.detail }),
      },
    })
  }

  private release(run: Run): void {
    if (this.current === run) this.current = undefined
    run.abort.abort()
    if (run.drain !== undefined) {
      clearTimeout(run.drain)
      run.drain = undefined
    }
    run.player.close()
  }

  private async read(run: Run): Promise<void> {
    let failure: Failure | undefined
    try {
      const plan = await this.ports.plan(run.target, run.abort.signal)
      if (run !== this.current) return
      if (plan.segments.length === 0) {
        failure = { kind: 'no-text' }
      } else {
        for (const segment of plan.segments) {
          await this.playedDownTo(run, plan.dispatchBelowMs)
          if (run !== this.current) return
          const request: SegmentRequest = {
            ...run.target,
            seq: plan.seq,
            voice: plan.voice,
            ...segment,
          }
          for await (const frame of this.ports.synthesize(request, run.abort.signal)) {
            if (run !== this.current) return
            run.player.enqueue(samples(frame.pcm), plan.sampleRate)
            this.audible(run)
          }
        }
      }
    } catch (error) {
      if (run !== this.current) return
      failure = { kind: 'failed', detail: errorMessage(error) }
    }
    await this.end(run, failure)
  }

  /** Let audio already received play out, then retire the run and publish its failure. */
  private async end(run: Run, failure: Failure | undefined): Promise<void> {
    run.closing = true
    await this.playedDownTo(run, 0)
    if (run !== this.current) return
    const target = run.target
    this.release(run)
    if (failure === undefined) {
      this.state.set({ reading: null, notice: null })
    } else {
      this.notice(target, failure)
    }
  }

  /** Wait until at most `ms` of queued audio remains, or until the run stops. */
  private async playedDownTo(run: Run, ms: number): Promise<void> {
    for (;;) {
      const excess = run.player.bufferedSeconds() * 1000 - ms
      if (run !== this.current || excess <= 0) return
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          clearTimeout(timer)
          run.abort.signal.removeEventListener('abort', wake)
          resolve()
        }
        const timer = setTimeout(wake, excess + SLACK_MS)
        run.abort.signal.addEventListener('abort', wake, { once: true })
      })
    }
  }

  private audible(run: Run): void {
    this.phase(run, 'playing')
    if (run.drain !== undefined) clearTimeout(run.drain)
    const check = (): void => {
      if (run !== this.current || run.closing === true) return
      const left = run.player.bufferedSeconds() * 1000
      if (left <= 0) this.phase(run, 'loading')
      else run.drain = setTimeout(check, left + SLACK_MS)
    }
    run.drain = setTimeout(check, run.player.bufferedSeconds() * 1000 + SLACK_MS)
  }

  private phase(run: Run, phase: 'loading' | 'playing'): void {
    const state = this.state.getSnapshot()
    if (run !== this.current || state.reading?.phase === phase) return
    this.state.set({ ...state, reading: { ...run.target, phase } })
  }
}

/** Seconds between queuing a chunk and its earliest start, so the first samples are not cut. */
const LEAD_SECONDS = 0.03
const INT16_RANGE = 32_768

/** Open one audio output; queued chunks play back to back. */
export function createPcmPlayer(context: AudioContext = new AudioContext()): PcmPlayer {
  const playing = new Set<AudioBufferSourceNode>()
  let end = 0
  return {
    enqueue(pcm, sampleRate) {
      const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
      const buffer = context.createBuffer(1, pcm.byteLength >> 1, sampleRate)
      const channel = buffer.getChannelData(0)
      for (let index = 0; index < channel.length; index++) {
        channel[index] = view.getInt16(index * 2, true) / INT16_RANGE
      }
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      const start = Math.max(end, context.currentTime + LEAD_SECONDS)
      source.start(start)
      end = start + buffer.duration
      playing.add(source)
      source.addEventListener('ended', () => { playing.delete(source) }, { once: true })
    },
    bufferedSeconds: () => Math.max(0, end - context.currentTime),
    close() {
      for (const source of playing) source.stop()
      playing.clear()
      void context.close()
    },
  }
}
