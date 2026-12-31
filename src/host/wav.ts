/** Minimal WAV parsing for the canonical 16-bit mono audio crossing ds-vox. */

export interface ParsedPcmWav {
  readonly audioFormat: number
  readonly channels: number
  readonly sampleRate: number
  readonly bitsPerSample: number
  readonly data: Uint8Array
}

function fourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset] ?? 0, bytes[offset + 1] ?? 0, bytes[offset + 2] ?? 0, bytes[offset + 3] ?? 0)
}

/**
 * Parse a PCM WAV container with RIFF chunks. Only the first `data` chunk is
 * returned; the providers validate encoding, channels, bit depth, and rate.
 */
export function parseWav(bytes: Uint8Array): ParsedPcmWav {
  if (bytes.byteLength < 44) throw new Error('Audio is not a complete WAV file')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (fourCC(bytes, 0) !== 'RIFF' || fourCC(bytes, 8) !== 'WAVE') {
    throw new Error('Audio is not a RIFF/WAVE file')
  }

  let format: Omit<ParsedPcmWav, 'data'> | undefined
  let data: Uint8Array | undefined
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const id = fourCC(bytes, offset)
    const size = view.getUint32(offset + 4, true)
    const payload = offset + 8
    if (id === 'fmt ') {
      if (size < 16 || payload + size > bytes.byteLength) throw new Error('WAV fmt chunk is malformed')
      format = {
        audioFormat: view.getUint16(payload, true),
        channels: view.getUint16(payload + 2, true),
        sampleRate: view.getUint32(payload + 4, true),
        bitsPerSample: view.getUint16(payload + 14, true),
      }
    } else if (id === 'data') {
      const remaining = bytes.byteLength - payload
      const declared = size === 0 || size === 0xffff_ffff ? remaining : size
      if (declared > remaining) throw new Error('WAV data chunk is truncated')
      data = bytes.subarray(payload, payload + declared)
    }
    offset = payload + size + (size % 2)
    if (data !== undefined) break
  }

  if (format === undefined || data === undefined) throw new Error('WAV file has no fmt or data chunk')
  return { ...format, data }
}

/** Duration of a PCM WAV recording in seconds. */
export function wavDurationSeconds(bytes: Uint8Array): number {
  try {
    const wav = parseWav(bytes)
    const bytesPerSecond = wav.sampleRate * wav.channels * (wav.bitsPerSample / 8)
    return bytesPerSecond > 0 ? wav.data.byteLength / bytesPerSecond : 0
  } catch {
    return 0
  }
}
