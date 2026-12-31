import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseWav, wavDurationSeconds } from '../src/host/wav.ts'
import { buildWav, pcmBytes, riffChunk } from './helpers/wav.ts'

test('parseWav extracts a valid 16-bit mono PCM payload verbatim', () => {
  const pcm = pcmBytes(16_000)
  const wav = buildWav({ sampleRate: 16_000, channels: 1, bitsPerSample: 16, data: pcm })
  const parsed = parseWav(wav)
  assert.equal(parsed.audioFormat, 1)
  assert.equal(parsed.channels, 1)
  assert.equal(parsed.sampleRate, 16_000)
  assert.equal(parsed.bitsPerSample, 16)
  assert.deepEqual(Buffer.from(parsed.data), pcm)
  assert.equal(parsed.data.byteLength, pcm.byteLength)
})

test('parseWav handles unknown RIFF chunks, odd-size padding and trailing chunks', () => {
  const pcm = pcmBytes(1_000)
  const wav = buildWav({
    sampleRate: 16_000,
    data: pcm,
    chunksAfterFormat: [riffChunk('JUNK', Buffer.from([1, 2, 3]))],
    chunksAfterData: [riffChunk('LIST', Buffer.from('INFOds-vox-test', 'ascii'))],
  })
  const parsed = parseWav(wav)
  assert.deepEqual(Buffer.from(parsed.data), pcm)
})

test('wavDurationSeconds computes duration from byte count, rate, channels and bit depth', () => {
  const cases: { sampleRate: number; bytes: number; seconds: number }[] = [
    { sampleRate: 16_000, bytes: 32_000, seconds: 1 },
    { sampleRate: 16_000, bytes: 8_000, seconds: 0.25 },
    { sampleRate: 48_000, bytes: 48_000, seconds: 0.5 },
    { sampleRate: 8_000, bytes: 8_000, seconds: 0.5 },
  ]
  for (const { sampleRate, bytes, seconds } of cases) {
    const wav = buildWav({ sampleRate, channels: 1, bitsPerSample: 16, data: Buffer.alloc(bytes) })
    assert.ok(
      Math.abs(wavDurationSeconds(wav) - seconds) < 1e-12,
      `${sampleRate} Hz, ${bytes} bytes should be ${seconds}s`,
    )
  }
})

test('parseWav rejects bytes that are too short or not a RIFF/WAVE file', () => {
  assert.throws(() => parseWav(new Uint8Array(0)), /complete WAV/i)
  assert.throws(() => parseWav(new Uint8Array(43)), /complete WAV/i)
  assert.throws(() => parseWav(Buffer.from('not a wav '.repeat(20), 'ascii')), /RIFF\/WAVE/i)
  assert.throws(
    () => parseWav(buildWav({ data: pcmBytes(32), waveId: 'AVI ' })),
    /RIFF\/WAVE/i,
  )
  assert.throws(
    () => parseWav(buildWav({ data: pcmBytes(32), riffId: 'RIFX' })),
    /RIFF\/WAVE/i,
  )
})

test('parseWav rejects a WAV without a fmt or data chunk', () => {
  // Padding keeps the file at least 44 bytes so the parser reaches its chunk scan.
  assert.throws(
    () => parseWav(buildWav({ includeData: false, chunksAfterFormat: [riffChunk('JUNK', Buffer.alloc(16))] })),
    /no fmt or data/i,
  )
  assert.throws(() => parseWav(buildWav({ includeFormat: false, data: pcmBytes(32) })), /no fmt or data/i)
  assert.throws(
    () => parseWav(buildWav({ includeData: false, chunksAfterFormat: [riffChunk('JUNK', Buffer.from([1]))] })),
    /no fmt or data/i,
  )
})

test('parseWav rejects truncated data and malformed fmt chunks', () => {
  const complete = buildWav({ data: pcmBytes(1_000) })
  assert.throws(() => parseWav(complete.subarray(0, complete.byteLength - 10)), /truncated/i)

  const shortFormat = buildWav({ data: pcmBytes(32), formatChunkSize: 8 })
  assert.throws(() => parseWav(shortFormat), /fmt chunk is malformed/i)

  const oversizedFormat = buildWav({ data: pcmBytes(32), formatChunkSize: 1_000 })
  assert.throws(() => parseWav(oversizedFormat), /fmt chunk is malformed/i)
})

test('wavDurationSeconds returns zero for invalid audio instead of throwing', () => {
  const invalid = [
    new Uint8Array(0),
    Buffer.from('definitely not a wav file', 'ascii'),
    buildWav({ includeData: false }),
    (() => {
      const wav = buildWav({ data: pcmBytes(1_000) })
      return wav.subarray(0, wav.byteLength - 10)
    })(),
  ]
  for (const bytes of invalid) {
    assert.equal(wavDurationSeconds(bytes), 0)
  }
})
