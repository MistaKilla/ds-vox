/*
 * Browser-owned microphone capture and native Web Audio resampling.
 *
 * Adapted from @deepseek-ai/dsh-experimental-client-ui-voice-input@0.4.0-rc.1
 * (src/client/audio.ts). Copyright (c) 2026 DeepSeek. MIT License; see
 * vendor/LICENSE-voice-input.txt. Local changes: the device-selection preview
 * was removed, device errors are classified a little more broadly, and
 * disposal avoids Promise.withResolvers so the file builds against ES2022 libs.
 */

/** Capture failure whose message is localized by the caller. */
export type RecordingFailureKind = 'unavailable' | 'permission' | 'empty' | 'cancelled' | 'interrupted' | 'deviceMissing'

/** Error holding the stable failure kind that the composer control translates. */
export class RecordingError extends Error {
  constructor(readonly kind: RecordingFailureKind) {
    super(kind)
    this.name = 'RecordingError'
  }
}

/** Native audio sample rate is resampled to the canonical 16 kHz mono stream. */
const TARGET_SAMPLE_RATE = 16_000

/**
 * Encode mono floating-point samples as the canonical PCM16 WAV accepted by the Host.
 * @param samples - native-resampled 16 kHz mono samples.
 * @returns complete little-endian WAV bytes.
 */
export function encodeWave(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at: number, value: string): void => {
    for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i)
  }
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, TARGET_SAMPLE_RATE, true); view.setUint32(28, TARGET_SAMPLE_RATE * 2, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i] ?? 0))
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

/**
 * Encode the binary recording for the existing JSON Remote carrier.
 * @param bytes - complete recording.
 * @returns base64 with no data URL prefix.
 */
export function audioBase64(bytes: Uint8Array): string {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(text)
}

/** One microphone acquisition, including a permission prompt that may settle after cancellation. */
export class Recording {
  private stream: MediaStream | undefined = undefined
  private recorder: MediaRecorder | undefined = undefined
  private context: AudioContext | undefined = undefined
  private analyser: AnalyserNode | undefined = undefined
  private samples = new Float32Array(256)
  private chunks: Blob[] = []
  private readonly lifetime = new AbortController()
  private disposal: Promise<void> | undefined = undefined

  constructor(private readonly onDispose: () => void) {}

  /**
   * Acquire the microphone and start encoding it for transcription.
   * @param onError - receives device interruptions before resource release completes.
   * @returns after capture starts; a cancelled permission grant immediately releases its tracks.
   */
  async start(onError?: (error: RecordingError) => void): Promise<void> {
    if (typeof MediaRecorder === 'undefined') throw new RecordingError('unavailable')
    const devices = (navigator as Partial<Navigator>).mediaDevices
    if (!devices) throw new RecordingError('unavailable')
    let stream: MediaStream
    try {
      stream = await devices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      })
    } catch (error) {
      if (error instanceof DOMException) {
        if (error.name === 'NotAllowedError' || error.name === 'SecurityError') throw new RecordingError('permission')
        if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') throw new RecordingError('deviceMissing')
        if (error.name === 'NotReadableError' || error.name === 'TrackStartError' || error.name === 'AbortError') {
          throw new RecordingError('interrupted')
        }
      }
      if (this.lifetime.signal.aborted) throw new RecordingError('cancelled')
      throw error
    }
    if (this.lifetime.signal.aborted) {
      stream.getTracks().forEach((track) => { track.stop() })
      throw new RecordingError('cancelled')
    }
    this.stream = stream
    try {
      this.context = new AudioContext()
      this.analyser = this.context.createAnalyser()
      this.analyser.fftSize = this.samples.length
      this.context.createMediaStreamSource(stream).connect(this.analyser)
      for (const track of stream.getTracks()) {
        track.addEventListener('ended', () => { this.interrupted(onError) }, { signal: this.lifetime.signal })
      }
    } catch (error) { await this.dispose(); throw error }
    if (this.lifetime.signal.aborted) throw new RecordingError('cancelled')
    try {
      this.recorder = new MediaRecorder(this.stream as MediaStream)
      this.recorder.ondataavailable = (event) => {
        if (!this.lifetime.signal.aborted && event.data.size > 0) this.chunks.push(event.data)
      }
      this.recorder.onerror = () => { this.interrupted(onError) }
      this.recorder.start()
    } catch (error) { await this.dispose(); throw error }
  }

  private interrupted(onError: ((error: RecordingError) => void) | undefined): void {
    if (this.lifetime.signal.aborted) return
    void this.dispose().catch(() => undefined)
    try { onError?.(new RecordingError('interrupted')) } catch (error) {
      console.error('ds-vox: recording error handler failed', error)
    }
  }

  /**
   * Read the live microphone signal.
   * @returns the measured RMS level, or zero outside capture.
   */
  amplitude(): number {
    if (!this.analyser) return 0
    this.analyser.getFloatTimeDomainData(this.samples)
    let sum = 0
    for (const sample of this.samples) sum += sample * sample
    return Math.sqrt(sum / this.samples.length)
  }

  /**
   * Finish capture and resample the recording.
   * @param maxDurationSeconds - truncate timer overshoot to the Host limit.
   * @returns one recording as canonical 16 kHz mono 16-bit WAV bytes.
   */
  async stop(maxDurationSeconds: number): Promise<Uint8Array<ArrayBuffer>> {
    const recorder = this.recorder
    const context = this.context
    if (!recorder || !context || recorder.state !== 'recording') {
      await this.dispose()
      throw new RecordingError('empty')
    }
    try {
      await new Promise<void>((resolve, reject) => {
        recorder.onstop = () => { resolve() }
        recorder.onerror = () => { reject(new RecordingError('empty')) }
        recorder.stop()
      })
      this.stream?.getTracks().forEach((track) => { track.stop() })
      this.lifetime.signal.throwIfAborted()
      const blob = new Blob(this.chunks, { type: recorder.mimeType })
      if (blob.size === 0) throw new RecordingError('empty')
      const decoded = await context.decodeAudioData(await blob.arrayBuffer())
      this.lifetime.signal.throwIfAborted()
      const frames = Math.max(1, Math.floor(Math.min(decoded.duration, maxDurationSeconds) * TARGET_SAMPLE_RATE))
      const offline = new OfflineAudioContext(1, frames, TARGET_SAMPLE_RATE)
      const source = offline.createBufferSource()
      source.buffer = decoded
      source.connect(offline.destination)
      source.start()
      const resampled = await offline.startRendering()
      this.lifetime.signal.throwIfAborted()
      return encodeWave(resampled.getChannelData(0))
    } finally { await this.dispose() }
  }

  /**
   * Release this recording and invalidate pending permission grants.
   * @returns the shared release promise, including any AudioContext close failure.
   */
  dispose(): Promise<void> {
    if (!this.disposal) {
      let settle: () => void = () => undefined
      let fail: (reason?: unknown) => void = () => undefined
      this.disposal = new Promise<void>((resolve, reject) => {
        settle = resolve
        fail = reject
      })
      void this.release().then(settle, fail)
    }
    return this.disposal
  }

  private async release(): Promise<void> {
    this.lifetime.abort(new RecordingError('cancelled'))
    if (this.recorder?.state === 'recording') {
      try { this.recorder.stop() } catch (error) { console.error('ds-vox: could not stop the recorder', error) }
    }
    this.stream?.getTracks().forEach((track) => { track.stop() })
    this.stream = undefined
    const context = this.context
    this.context = undefined
    this.analyser = undefined
    this.chunks = []
    try {
      if (context && context.state !== 'closed') await context.close()
    } finally { this.onDispose() }
  }
}
