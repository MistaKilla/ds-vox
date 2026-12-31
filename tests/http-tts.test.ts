import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_TTS_MODEL, DEFAULT_TTS_VOICES, TTS_PROVIDER_ID, TTS_SAMPLE_RATE, TTS_TOKEN_REF,
  type VoxConfigValues,
} from '../src/shared/contract.ts'
import { createHttpTtsProvider } from '../src/host/http-tts.ts'
import { getClosedPort, sendResponse, sleep, startMockServer } from './helpers/mock-server.ts'
import { fakeCredentialContext, secretCanary, testConfig } from './helpers/provider.ts'
import { buildWav, pcmBytes } from './helpers/wav.ts'

function ttsWav(dataLength = 9_600): Buffer {
  return buildWav({
    audioFormat: 1,
    channels: 1,
    sampleRate: 48_000,
    bitsPerSample: 16,
    data: pcmBytes(dataLength),
  })
}

function createProvider(options: {
  url?: string
  overrides?: Partial<VoxConfigValues>
  secrets?: Record<string, string | undefined>
} = {}) {
  const { ctx, resolvedRefs } = fakeCredentialContext(options.secrets ?? {})
  const config = testConfig({ ttsUrl: options.url ?? '', ...options.overrides })
  const { provider, refresh } = createHttpTtsProvider({ ctx, getConfig: () => config })
  return { provider, refresh, config, resolvedRefs }
}

function failureMessage(result: { phase: string }): string {
  assert.equal(result.phase, 'failed')
  return (result as { message?: string }).message ?? ''
}

async function collectInto(iterable: AsyncIterable<Uint8Array>, sink: Buffer[] = []): Promise<Buffer[]> {
  for await (const chunk of iterable) sink.push(Buffer.from(chunk))
  return sink
}

test('HTTP TTS provider exposes the TTS contract metadata', () => {
  const { provider } = createProvider()
  assert.equal(provider.info.id, TTS_PROVIDER_ID)
  assert.equal(provider.info.id, 'vox-tts-http')
  assert.equal(provider.info.location, 'host-local')
  assert.deepEqual(provider.info.audio, { encoding: 'pcm-s16le', sampleRate: 48_000 })
  assert.equal(provider.info.audio.sampleRate, TTS_SAMPLE_RATE)
  assert.deepEqual([...provider.info.voices], [...DEFAULT_TTS_VOICES])
  // The configured voice list supplies the default when the shared TTS row has no saved voice.
  assert.deepEqual([...provider.info.voices], ['default'])
  assert.ok(Number.isInteger(provider.info.maxCharacters) && provider.info.maxCharacters > 0)
  assert.equal(typeof provider.availability.snapshot, 'function')
  assert.equal(typeof provider.availability.subscribe, 'function')
})

test('offered voices and model come from volatile settings without re-registering', async (t) => {
  const data = pcmBytes(9_600)
  const wav = buildWav({ sampleRate: 48_000, channels: 1, bitsPerSample: 16, data })
  const server = await startMockServer((_request, response) => {
    sendResponse(response, { status: 200, headers: { 'content-type': 'audio/wav' }, body: wav })
  })
  t.after(() => server.close())

  const { provider, config } = createProvider({
    url: server.url,
    overrides: { ttsVoices: ['voice-a', 'voice-b'], ttsModel: 'custom-tts-model' },
  })
  assert.deepEqual([...provider.info.voices], ['voice-a', 'voice-b'])

  config.ttsVoices = ['voice-c']
  config.ttsModel = 'another-tts-model'
  assert.deepEqual([...provider.info.voices], ['voice-c'], 'provider info must read the current volatile list')

  await assert.rejects(
    collectInto(provider.synthesize({ text: 'hi', voice: 'voice-a' }, new AbortController().signal)),
    /Unsupported TTS voice: voice-a/,
  )
  await collectInto(provider.synthesize({ text: 'hi', voice: 'voice-c' }, new AbortController().signal))
  let body = JSON.parse(server.requests[0]!.body.toString('utf8')) as Record<string, unknown>
  assert.equal(body.model, 'another-tts-model')
  assert.equal(body.voice, 'voice-c')

  config.ttsModel = '   '
  await collectInto(provider.synthesize({ text: 'hi', voice: 'voice-c' }, new AbortController().signal))
  body = JSON.parse(server.requests[1]!.body.toString('utf8')) as Record<string, unknown>
  assert.equal(body.model, DEFAULT_TTS_MODEL, 'an empty model falls back to the generic default')
})

test('HTTP TTS availability follows config changes and refresh() notifies subscribers', () => {
  const { provider, refresh, config } = createProvider({
    overrides: { ttsEnabled: false, ttsUrl: 'http://127.0.0.1:9' },
  })
  const availability = provider.availability

  assert.match(failureMessage(availability.snapshot()), /disabled/i)

  let notifications = 0
  const unsubscribe = availability.subscribe(() => { notifications++ })
  assert.equal(typeof unsubscribe, 'function')

  config.ttsEnabled = true
  config.ttsUrl = ''
  refresh()
  assert.equal(notifications, 1)
  assert.match(failureMessage(availability.snapshot()), /HTTP TTS/)
  assert.match(failureMessage(availability.snapshot()), /not configured/i)

  config.ttsUrl = 'http://127.0.0.1:9'
  refresh()
  assert.equal(notifications, 2)
  assert.deepEqual(availability.snapshot(), { phase: 'ready' })

  config.ttsUrl = 'ftp://example.test'
  refresh()
  assert.equal(notifications, 3)
  assert.match(failureMessage(availability.snapshot()), /http or https/i)

  config.ttsUrl = 'http://127.0.0.1:9'
  config.ttsPath = '/v1/audio/speech?debug=1'
  refresh()
  assert.equal(notifications, 4)
  assert.match(failureMessage(availability.snapshot()), /query or fragment/i)

  config.ttsPath = '/v1/audio/speech'
  config.ttsEnabled = false
  refresh()
  assert.equal(notifications, 5)
  assert.match(failureMessage(availability.snapshot()), /disabled/i)

  unsubscribe()
  refresh()
  assert.equal(notifications, 5, 'unsubscribed listeners must not be notified')
})

test('synthesize POSTs JSON, sends Authorization and yields headerless PCM chunks equal to the WAV data', async (t) => {
  const data = pcmBytes(100_000)
  const wav = buildWav({ sampleRate: 48_000, channels: 1, bitsPerSample: 16, data })
  const server = await startMockServer((_request, response) => {
    // Deliberately not audio/wav: the provider must not trust the response Content-Type.
    sendResponse(response, {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
      body: wav,
    })
  })
  t.after(() => server.close())

  const token = secretCanary('tts')
  const { provider, resolvedRefs } = createProvider({
    url: server.url,
    secrets: { [TTS_TOKEN_REF]: token },
    overrides: { ttsVoices: ['voice-a', 'voice-b'] },
  })
  const text = 'Привет, это проверка синтеза.'
  const voice = 'voice-a'
  const chunks = await collectInto(provider.synthesize({ text, voice }, new AbortController().signal))

  assert.ok(chunks.length >= 2, `large audio must be streamed as multiple chunks, got ${chunks.length}`)
  for (let index = 0; index < chunks.length; index++) {
    const chunk = chunks[index]!
    assert.ok(chunk.byteLength > 0, `chunk #${index} must not be empty`)
    assert.equal(chunk.byteLength % 2, 0, `chunk #${index} must contain whole 16-bit samples`)
  }
  const joined = Buffer.concat(chunks)
  assert.equal(joined.byteLength, data.byteLength)
  assert.ok(joined.equals(data), 'concatenated chunks must equal the WAV data chunk without its header')

  assert.deepEqual(resolvedRefs, [TTS_TOKEN_REF])
  assert.equal(server.requests.length, 1)
  const request = server.requests[0]!
  assert.equal(request.method, 'POST')
  assert.equal(request.url, '/v1/audio/speech')
  assert.equal(request.headers.authorization, `Bearer ${token}`)
  assert.match(String(request.headers['content-type']), /^application\/json/i)

  const body = JSON.parse(request.body.toString('utf8')) as Record<string, unknown>
  assert.equal(body.model, DEFAULT_TTS_MODEL)
  assert.equal(body.model, 'default')
  assert.equal(body.input, text)
  assert.equal(body.voice, voice)
  assert.equal(body.response_format, 'wav')
})

test('synthesize uses the base URL path, omits Authorization without a credential and speaks the requested text', async (t) => {
  const data = pcmBytes(9_600)
  const wav = buildWav({ sampleRate: 48_000, channels: 1, bitsPerSample: 16, data })
  const server = await startMockServer((_request, response) => {
    sendResponse(response, { status: 200, headers: { 'content-type': 'audio/wav' }, body: wav })
  })
  t.after(() => server.close())

  const { provider, resolvedRefs } = createProvider({
    url: `${server.url}/base`,
    overrides: { ttsPath: '/v1/audio/speech' },
  })
  const chunks = await collectInto(
    provider.synthesize({ text: 'hello from ds-vox', voice: 'default' }, new AbortController().signal),
  )
  assert.ok(Buffer.concat(chunks).equals(data))

  assert.deepEqual(resolvedRefs, [TTS_TOKEN_REF])
  assert.equal(server.requests.length, 1)
  const request = server.requests[0]!
  assert.equal(request.method, 'POST')
  assert.equal(request.url, '/base/v1/audio/speech')
  assert.equal(request.headers.authorization, undefined, 'no credential must mean no Authorization header')
  const body = JSON.parse(request.body.toString('utf8')) as Record<string, unknown>
  assert.equal(body.model, DEFAULT_TTS_MODEL)
  assert.equal(body.input, 'hello from ds-vox')
  assert.equal(body.voice, 'default')
  assert.equal(body.response_format, 'wav')
})

test('synthesize rejects WAV responses that are not 48 kHz mono 16-bit PCM', async (t) => {
  const cases: { name: string; wav: Buffer }[] = [
    { name: '8-bit PCM', wav: buildWav({ bitsPerSample: 8, data: Buffer.alloc(9_600) }) },
    { name: '32-bit PCM', wav: buildWav({ bitsPerSample: 32, data: Buffer.alloc(9_600) }) },
    { name: 'stereo', wav: buildWav({ channels: 2, data: Buffer.alloc(9_600) }) },
    { name: '44100 Hz', wav: buildWav({ sampleRate: 44_100, data: Buffer.alloc(9_600) }) },
    { name: '16 kHz', wav: buildWav({ sampleRate: 16_000, data: Buffer.alloc(9_600) }) },
    { name: 'float format', wav: buildWav({ audioFormat: 3, bitsPerSample: 32, data: Buffer.alloc(9_600) }) },
  ]
  const server = await startMockServer((_request, response, index) => {
    sendResponse(response, {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
      body: cases[index]?.wav ?? Buffer.alloc(0),
    })
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url })
  for (const testCase of cases) {
    const chunks: Buffer[] = []
    await assert.rejects(
      collectInto(provider.synthesize({ text: 'hi', voice: 'default' }, new AbortController().signal), chunks),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /HTTP TTS service WAV format is unsupported/i)
        assert.match(error.message, /48000 Hz/)
        assert.equal(chunks.length, 0, 'no PCM chunk may be yielded for an invalid format')
        return true
      },
      testCase.name,
    )
  }
  assert.equal(server.requests.length, cases.length)
})

test('synthesize rejects malformed, truncated, empty or odd-length WAV audio', async (t) => {
  const truncated = (() => {
    const wav = buildWav({ data: pcmBytes(1_000) })
    return wav.subarray(0, wav.byteLength - 10)
  })()
  const cases: { name: string; body: Buffer; expected: RegExp }[] = [
    { name: 'not a WAV', body: Buffer.from('this is not a wav file', 'ascii'), expected: /invalid WAV audio/i },
    { name: 'missing data chunk', body: buildWav({ includeData: false }), expected: /invalid WAV audio/i },
    { name: 'truncated data chunk', body: truncated, expected: /invalid WAV audio/i },
    {
      name: 'empty PCM data',
      body: buildWav({ sampleRate: 48_000, data: Buffer.alloc(0) }),
      expected: /empty or malformed PCM/i,
    },
    {
      name: 'odd PCM length',
      body: buildWav({ sampleRate: 48_000, data: Buffer.alloc(3) }),
      expected: /empty or malformed PCM/i,
    },
  ]
  const server = await startMockServer((_request, response, index) => {
    sendResponse(response, {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
      body: cases[index]?.body ?? Buffer.alloc(0),
    })
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url })
  for (const testCase of cases) {
    const chunks: Buffer[] = []
    await assert.rejects(
      collectInto(provider.synthesize({ text: 'hi', voice: 'default' }, new AbortController().signal), chunks),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /HTTP TTS/)
        assert.match(error.message, testCase.expected)
        assert.equal(chunks.length, 0)
        return true
      },
      testCase.name,
    )
  }
  assert.equal(server.requests.length, cases.length)
})

test('synthesize reports HTTP 401, 403, 400 and 500 responses as errors', async (t) => {
  const responses = [
    { status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'unauthorized' }) },
    { status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'forbidden' }) },
    { status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'bad voice parameter' }) },
    { status: 500, contentType: 'text/plain', body: 'backend exploded' },
  ]
  const server = await startMockServer((_request, response, index) => {
    const entry = responses[index] ?? responses[responses.length - 1]!
    sendResponse(response, {
      status: entry.status,
      headers: { 'content-type': entry.contentType },
      body: entry.body,
    })
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url })
  const expectations: RegExp[] = [
    /HTTP TTS service rejected the access token \(HTTP 401\)/i,
    /HTTP TTS service rejected the access token \(HTTP 403\)/i,
    /HTTP TTS service returned HTTP 400: bad voice parameter/i,
    /HTTP TTS service returned HTTP 500: backend exploded/i,
  ]
  for (let index = 0; index < responses.length; index++) {
    const chunks: Buffer[] = []
    await assert.rejects(
      collectInto(provider.synthesize({ text: 'hi', voice: 'default' }, new AbortController().signal), chunks),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, expectations[index]!)
        assert.equal(chunks.length, 0)
        return true
      },
      `response #${index}`,
    )
  }
  assert.equal(server.requests.length, responses.length)
})

test('synthesize redacts a TTS token echoed by a 500 error body', async (t) => {
  const token = secretCanary('tts')
  const server = await startMockServer((_request, response) => {
    sendResponse(response, {
      status: 500,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: { message: `upstream rejected bearer ${token}` } }),
    })
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url, secrets: { [TTS_TOKEN_REF]: token } })
  const chunks: Buffer[] = []
  await assert.rejects(
    collectInto(provider.synthesize({ text: 'hi', voice: 'default' }, new AbortController().signal), chunks),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /HTTP TTS service returned HTTP 500/i)
      assert.equal(error.message.includes(token), false, 'the token must not appear in the diagnostic')
      assert.match(error.message, /\[redacted\]/, 'the token must be replaced, not merely dropped with the detail')
      assert.equal(chunks.length, 0)
      return true
    },
  )
})

test('synthesize validates text and voice before making any HTTP request', async (t) => {
  const server = await startMockServer((_request, response) => {
    sendResponse(response, {
      status: 200,
      headers: { 'content-type': 'audio/wav' },
      body: ttsWav(),
    })
  })
  t.after(() => server.close())

  const enabled = createProvider({ url: server.url })
  const signal = new AbortController().signal

  await assert.rejects(collectInto(enabled.provider.synthesize({ text: '', voice: 'default' }, signal)), /no text to speak/i)
  await assert.rejects(collectInto(enabled.provider.synthesize({ text: '   \n\t', voice: 'default' }, signal)), /no text to speak/i)
  await assert.rejects(collectInto(enabled.provider.synthesize({ text: 'hi', voice: 'not-a-voice' }, signal)), /Unsupported TTS voice/i)

  const disabled = createProvider({ url: server.url, overrides: { ttsEnabled: false } })
  await assert.rejects(collectInto(disabled.provider.synthesize({ text: 'hi', voice: 'default' }, signal)), /disabled/i)

  assert.equal(server.requests.length, 0, 'invalid input must not reach the network')
})

test('synthesize stops yielding PCM when the caller cancels between chunks', async (t) => {
  const data = pcmBytes(100_000)
  const wav = buildWav({ sampleRate: 48_000, channels: 1, bitsPerSample: 16, data })
  const server = await startMockServer((_request, response) => {
    sendResponse(response, { status: 200, headers: { 'content-type': 'audio/wav' }, body: wav })
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url })
  const controller = new AbortController()
  const iterator = provider.synthesize({ text: 'hi', voice: 'default' }, controller.signal)[Symbol.asyncIterator]()
  const first = await iterator.next()
  if (first.done) assert.fail('expected a PCM chunk before cancellation')
  assert.ok(first.value.byteLength > 0)
  assert.equal(first.value.byteLength % 2, 0)

  controller.abort()
  await assert.rejects(iterator.next(), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.equal(error.name, 'AbortError')
    return true
  })
})

test('synthesize reports a timeout when the response body stalls after the 200 headers', async (t) => {
  const token = secretCanary('tts')
  const server = await startMockServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'audio/wav' })
    response.write(Buffer.from('RIFF\u0000\u0000\u0000\u0000WAVEpartial', 'binary'))
    // Deliberately never end the body: the deadline must abort the body read.
  })
  t.after(() => server.close())

  const { provider } = createProvider({
    url: server.url,
    secrets: { [TTS_TOKEN_REF]: token },
    overrides: { ttsTimeoutMs: 150 },
  })
  const started = performance.now()
  await assert.rejects(
    collectInto(provider.synthesize({ text: 'hi', voice: 'default' }, new AbortController().signal)),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /HTTP TTS request timed out after 150 ms/)
      assert.doesNotMatch(error.message, /Could not read audio/i)
      assert.equal(error.message.includes(token), false)
      return true
    },
  )
  const elapsed = performance.now() - started
  assert.ok(elapsed < 700, `timeout must abort a stalled body (took ${elapsed}ms)`)
  assert.equal(server.requests.length, 1)
})

test('synthesize preserves the caller abort reason while reading a stalled response body', async (t) => {
  let markHeadersWritten!: () => void
  const headersWritten = new Promise<void>((resolve) => { markHeadersWritten = resolve })
  const server = await startMockServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'audio/wav' })
    response.write(Buffer.from('RIFF\u0000\u0000\u0000\u0000WAVEpartial', 'binary'))
    markHeadersWritten()
  })
  t.after(() => server.close())

  const { provider } = createProvider({
    url: server.url,
    overrides: { ttsTimeoutMs: 10_000 },
  })
  const controller = new AbortController()
  const reason = new Error('qa cancelled while reading the audio body')
  const pending = collectInto(provider.synthesize({ text: 'hi', voice: 'default' }, controller.signal))
  const rejection = assert.rejects(pending, (error: unknown) => {
    assert.equal(error, reason)
    return true
  })

  await server.waitForRequest(1)
  await headersWritten
  await sleep(20)
  controller.abort(reason)
  await rejection
})

test('synthesize reports an unreachable server clearly and without the token', async () => {
  const port = await getClosedPort()
  const token = secretCanary('tts')
  const { provider } = createProvider({
    url: `http://127.0.0.1:${port}`,
    secrets: { [TTS_TOKEN_REF]: token },
    overrides: { ttsTimeoutMs: 5_000 },
  })
  const started = performance.now()
  await assert.rejects(
    collectInto(provider.synthesize({ text: 'hi', voice: 'default' }, new AbortController().signal)),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /HTTP TTS/i)
      assert.match(error.message, /request failed|fetch failed|ECONNREFUSED/i)
      assert.equal(error.message.includes(token), false)
      return true
    },
  )
  assert.ok(performance.now() - started < 4_000, 'connection refusal must not wait for the provider timeout')
})
