/** In-memory WAV fixtures for ds-vox contract tests. No audio files are stored in the repository. */

/** Build one RIFF chunk (header, payload and the word-alignment pad byte). */
export function riffChunk(id: string, data: Uint8Array, declaredSize?: number): Buffer {
  if (id.length !== 4) throw new Error(`RIFF chunk id must be four characters: ${id}`)
  const size = declaredSize ?? data.byteLength
  const header = Buffer.alloc(8)
  header.write(id, 0, 4, 'ascii')
  header.writeUInt32LE(size >>> 0, 4)
  const pad = data.byteLength % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0)
  return Buffer.concat([header, Buffer.from(data), pad])
}

export interface BuildWavOptions {
  audioFormat?: number
  channels?: number
  sampleRate?: number
  bitsPerSample?: number
  data?: Uint8Array
  chunksAfterFormat?: Uint8Array[]
  chunksAfterData?: Uint8Array[]
  includeFormat?: boolean
  includeData?: boolean
  formatChunkSize?: number
  riffId?: string
  waveId?: string
}

/** Build a minimal PCM WAV container. Data bytes are stored verbatim, without sample conversion. */
export function buildWav(options: BuildWavOptions = {}): Buffer {
  const {
    audioFormat = 1,
    channels = 1,
    sampleRate = 16_000,
    bitsPerSample = 16,
    data = Buffer.alloc(0),
    chunksAfterFormat = [],
    chunksAfterData = [],
    includeFormat = true,
    includeData = true,
    formatChunkSize,
    riffId = 'RIFF',
    waveId = 'WAVE',
  } = options

  const format = Buffer.alloc(16)
  const blockAlign = channels * Math.max(1, Math.ceil(bitsPerSample / 8))
  format.writeUInt16LE(audioFormat, 0)
  format.writeUInt16LE(channels, 2)
  format.writeUInt32LE(sampleRate, 4)
  format.writeUInt32LE(sampleRate * blockAlign, 8)
  format.writeUInt16LE(blockAlign, 12)
  format.writeUInt16LE(bitsPerSample, 14)

  const chunks: Buffer[] = []
  if (includeFormat) chunks.push(riffChunk('fmt ', format, formatChunkSize))
  for (const chunk of chunksAfterFormat) chunks.push(Buffer.from(chunk))
  if (includeData) chunks.push(riffChunk('data', data))
  for (const chunk of chunksAfterData) chunks.push(Buffer.from(chunk))

  const body = Buffer.concat(chunks)
  const header = Buffer.alloc(12)
  header.write(riffId, 0, 4, 'ascii')
  header.writeUInt32LE(4 + body.length, 4)
  header.write(waveId, 8, 4, 'ascii')
  return Buffer.concat([header, body])
}

/** Deterministic non-zero PCM bytes; the content is irrelevant, byte identity is what tests assert. */
export function pcmBytes(length: number, seed = 17): Buffer {
  if (length < 0 || !Number.isInteger(length)) throw new Error('PCM length must be a non-negative integer')
  const bytes = Buffer.alloc(length)
  for (let index = 0; index < length; index++) bytes[index] = (index * 31 + seed) & 0xff
  return bytes
}
