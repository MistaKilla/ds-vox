import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STT_LANGUAGES, STT_PROVIDER_ID, STT_TOKEN_REF, type VoxConfigValues } from '../src/shared/contract.ts'
import { createHttpSttProvider } from '../src/host/http-stt.ts'
import { getClosedPort, sendJson, sleep, startMockServer } from './helpers/mock-server.ts'
import { filePartBytes, parseMultipart } from './helpers/multipart.ts'
import { fakeCredentialContext, secretCanary, testConfig } from './helpers/provider.ts'
import { buildWav, pcmBytes } from './helpers/wav.ts'

function sttWav(seconds = 0.25): Buffer {
  return buildWav({
    sampleRate: 16_000,
    channels: 1,
    bitsPerSample: 16,
    data: pcmBytes(Math.round(seconds * 16_000 * 2)),
  })
}

function createProvider(options: {
  url?: string
  overrides?: Partial<VoxConfigValues>
  secrets?: Record<string, string | undefined>
} = {}) {
  const { ctx, resolvedRefs } = fakeCredentialContext(options.secrets ?? {})
  const config = testConfig({ sttUrl: options.url ?? '', ...options.overrides })
  const { provider, refresh } = createHttpSttProvider({ ctx, getConfig: () => config })
  return { provider, refresh, config, resolvedRefs }
}

function failureMessage(result: { phase: string }): string {
  assert.equal(result.phase, 'failed')
  return (result as { message?: string }).message ?? ''
}

test('HTTP STT provider exposes the STT contract metadata and preparation controls', async () => {
  const { provider } = createProvider()
  assert.equal(provider.info.id, STT_PROVIDER_ID)
  assert.equal(provider.info.id, 'vox-stt-http')
  assert.equal(provider.info.location, 'host-local')
  assert.deepEqual([...provider.info.languages], [...STT_LANGUAGES])
  assert.deepEqual([...provider.info.languages], ['auto', 'ru', 'en'])
  assert.equal(typeof provider.preparation.snapshot, 'function')
  assert.equal(typeof provider.preparation.subscribe, 'function')
  assert.equal(typeof provider.preparation.prepare, 'function')
  assert.equal(typeof provider.preparation.cancel, 'function')
  assert.doesNotThrow(() => provider.preparation.prepare())
  await provider.preparation.cancel()
  const unsubscribe = provider.preparation.subscribe(() => {})
  assert.equal(typeof unsubscribe, 'function')
  unsubscribe()
})

test('transcribe sends the optional model only when configured', async (t) => {
  const server = await startMockServer((_request, response) => {
    sendJson(response, { text: 'ok' })
  })
  t.after(() => server.close())

  const audio = sttWav(0.25)
  const unconfigured = createProvider({ url: server.url })
  await unconfigured.provider.transcribe({ audio, language: 'auto' }, new AbortController().signal)
  const configured = createProvider({ url: server.url, overrides: { sttModel: '  custom-stt-model  ' } })
  await configured.provider.transcribe({ audio, language: 'auto' }, new AbortController().signal)

  assert.equal(server.requests.length, 2)
  const first = server.requests[0]!
  const second = server.requests[1]!
  const firstForm = await parseMultipart(first.body, first.headers['content-type'])
  const secondForm = await parseMultipart(second.body, second.headers['content-type'])
  assert.equal(firstForm.get('model'), null, 'an empty model must not be sent')
  assert.equal(firstForm.get('language'), 'auto')
  assert.equal(secondForm.get('model'), 'custom-stt-model')
  assert.equal(secondForm.get('language'), 'auto')
})

test('HTTP STT readiness follows config changes and refresh() notifies subscribers', () => {
  const { provider, refresh, config } = createProvider({
    overrides: { sttEnabled: false, sttUrl: 'http://127.0.0.1:9' },
  })
  const preparation = provider.preparation

  assert.match(failureMessage(preparation.snapshot()), /disabled/i)

  let notifications = 0
  const unsubscribe = preparation.subscribe(() => { notifications++ })
  assert.equal(typeof unsubscribe, 'function')

  config.sttEnabled = true
  config.sttUrl = ''
  refresh()
  assert.equal(notifications, 1)
  assert.match(failureMessage(preparation.snapshot()), /not configured/i)

  config.sttUrl = 'http://127.0.0.1:9'
  refresh()
  assert.equal(notifications, 2)
  assert.deepEqual(preparation.snapshot(), { phase: 'ready' })

  config.sttUrl = 'ftp://example.test'
  refresh()
  assert.equal(notifications, 3)
  assert.match(failureMessage(preparation.snapshot()), /http or https/i)

  config.sttUrl = 'http://127.0.0.1:9'
  config.sttPath = '/inference?debug=1'
  refresh()
  assert.equal(notifications, 4)
  assert.match(failureMessage(preparation.snapshot()), /query or fragment/i)

  config.sttPath = '/inference'
  config.sttEnabled = false
  refresh()
  assert.equal(notifications, 5)
  assert.match(failureMessage(preparation.snapshot()), /disabled/i)

  unsubscribe()
  refresh()
  assert.equal(notifications, 5, 'unsubscribed listeners must not be notified')
})

test('transcribe POSTs multipart audio, response_format=json and explicit language=auto', async (t) => {
  const server = await startMockServer((_request, response) => {
    sendJson(response, { text: '  привет, мир  \n' })
  })
  t.after(() => server.close())

  const token = secretCanary('stt')
  const { provider, resolvedRefs } = createProvider({
    url: server.url,
    secrets: { [STT_TOKEN_REF]: token },
  })
  const audio = sttWav(0.25)
  const result = await provider.transcribe({ audio, language: 'auto' }, new AbortController().signal)

  assert.equal(result.text, 'привет, мир')
  assert.ok(Math.abs(result.audioSeconds - 0.25) < 1e-9, `audioSeconds=${result.audioSeconds}`)
  assert.equal(typeof result.inferenceSeconds, 'number')
  assert.ok(Number.isFinite(result.inferenceSeconds))
  assert.ok(result.inferenceSeconds >= 0, `inferenceSeconds=${result.inferenceSeconds}`)

  assert.deepEqual(resolvedRefs, [STT_TOKEN_REF])
  assert.equal(server.requests.length, 1)
  const request = server.requests[0]!
  assert.equal(request.method, 'POST')
  assert.equal(request.url, '/inference')
  assert.equal(request.headers.authorization, `Bearer ${token}`)
  assert.match(String(request.headers['content-type']), /^multipart\/form-data;\s*boundary=/i)

  const form = await parseMultipart(request.body, request.headers['content-type'])
  const file = form.get('file')
  assert.ok(file instanceof Blob, 'the multipart file field must be present')
  assert.deepEqual(await filePartBytes(form, 'file'), audio)
  assert.equal(form.get('response_format'), 'json')
  assert.equal(form.get('language'), 'auto', 'auto must be sent explicitly: some servers default to English when omitted')
  assert.equal(form.getAll('file').length, 1)
  assert.equal(form.getAll('response_format').length, 1)
})

test('transcribe sends the language hint for ru and no Authorization without a credential', async (t) => {
  const server = await startMockServer((_request, response) => {
    sendJson(response, { text: 'ok' })
  })
  t.after(() => server.close())

  const { provider, resolvedRefs } = createProvider({ url: server.url })
  const audio = sttWav(0.5)
  const result = await provider.transcribe({ audio, language: 'ru' }, new AbortController().signal)

  assert.equal(result.text, 'ok')
  assert.ok(Math.abs(result.audioSeconds - 0.5) < 1e-9)
  assert.deepEqual(resolvedRefs, [STT_TOKEN_REF])
  assert.equal(server.requests.length, 1)
  const request = server.requests[0]!
  assert.equal(request.headers.authorization, undefined, 'no credential must mean no Authorization header')

  const form = await parseMultipart(request.body, request.headers['content-type'])
  assert.equal(form.get('language'), 'ru')
  assert.equal(form.get('response_format'), 'json')
  assert.deepEqual(await filePartBytes(form, 'file'), audio)
})

test('transcribe trims text and returns an empty transcript when no speech was recognized', async (t) => {
  const responses = [{ text: '  hello world \n' }, { text: '   \n\t' }, { text: '' }]
  const server = await startMockServer((_request, response, index) => {
    sendJson(response, responses[index] ?? { text: 'unexpected request' })
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url })
  const audio = sttWav(0.25)
  const expected = ['hello world', '', '']
  for (const text of expected) {
    const result = await provider.transcribe({ audio, language: 'auto' }, new AbortController().signal)
    assert.equal(result.text, text)
    assert.ok(Math.abs(result.audioSeconds - 0.25) < 1e-9)
    assert.ok(Number.isFinite(result.inferenceSeconds))
  }
  assert.equal(server.requests.length, 3)
})

test('transcribe reports inferenceSeconds from a measured request duration', async (t) => {
  const server = await startMockServer(async (_request, response) => {
    await sleep(120, response)
    sendJson(response, { text: 'measured' })
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url })
  const result = await provider.transcribe({ audio: sttWav(0.25), language: 'auto' }, new AbortController().signal)
  assert.equal(result.text, 'measured')
  assert.ok(result.inferenceSeconds >= 0.08, `inferenceSeconds=${result.inferenceSeconds} should include the server delay`)
  assert.ok(result.inferenceSeconds < 5, `inferenceSeconds=${result.inferenceSeconds} should be a plausible duration`)
})

test('transcribe reports HTTP 401 and 403 without revealing the token echoed by the server', async (t) => {
  const statuses = [401, 403]
  const token = secretCanary('stt')
  const server = await startMockServer((_request, response, index) => {
    sendJson(response, { error: { message: `server saw bearer ${token}` } }, { status: statuses[index] ?? 500 })
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url, secrets: { [STT_TOKEN_REF]: token } })
  const audio = sttWav(0.1)
  for (const status of statuses) {
    await assert.rejects(
      provider.transcribe({ audio, language: 'auto' }, new AbortController().signal),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /access token/i)
        assert.match(error.message, new RegExp(`HTTP ${status}`))
        assert.equal(error.message.includes(token), false, 'the token must not appear in the diagnostic')
        return true
      },
      `HTTP ${status}`,
    )
  }
  assert.equal(server.requests.length, 2)
})

test('transcribe reports HTTP 500 without revealing the token echoed by the server', async (t) => {
  const token = secretCanary('stt')
  const server = await startMockServer((_request, response) => {
    sendJson(response, { error: `upstream failure while handling bearer ${token}` }, { status: 500 })
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url, secrets: { [STT_TOKEN_REF]: token } })
  await assert.rejects(
    provider.transcribe({ audio: sttWav(0.1), language: 'auto' }, new AbortController().signal),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /HTTP 500/)
      assert.equal(error.message.includes(token), false)
      return true
    },
  )
})

test('transcribe rejects invalid JSON from a successful response', async (t) => {
  const server = await startMockServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"text": "unterminated')
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url })
  await assert.rejects(
    provider.transcribe({ audio: sttWav(0.1), language: 'auto' }, new AbortController().signal),
    /invalid JSON/i,
  )
})

test('transcribe rejects a response without a string text field', async (t) => {
  const payloads: unknown[] = [{}, { text: 42 }, { text: null }, []]
  const server = await startMockServer((_request, response, index) => {
    sendJson(response, payloads[index] ?? { text: 'unexpected request' })
  })
  t.after(() => server.close())

  const { provider } = createProvider({ url: server.url })
  for (let index = 0; index < payloads.length; index++) {
    await assert.rejects(
      provider.transcribe({ audio: sttWav(0.1), language: 'auto' }, new AbortController().signal),
      /no text field/i,
      `payload #${index}`,
    )
  }
})

test('transcribe times out when the server delays its response and never reveals the token', async (t) => {
  const token = secretCanary('stt')
  const server = await startMockServer(async (_request, response) => {
    await sleep(800, response)
    sendJson(response, { text: 'too late' })
  })
  t.after(() => server.close())

  const { provider } = createProvider({
    url: server.url,
    secrets: { [STT_TOKEN_REF]: token },
    overrides: { sttTimeoutMs: 120 },
  })
  const started = performance.now()
  await assert.rejects(
    provider.transcribe({ audio: sttWav(0.1), language: 'auto' }, new AbortController().signal),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /HTTP STT/i)
      assert.match(error.message, /timed out/i)
      assert.match(error.message, /120 ms/)
      assert.equal(error.message.includes(token), false)
      return true
    },
  )
  const elapsed = performance.now() - started
  assert.ok(elapsed < 700, `timeout must not wait for the full server delay (took ${elapsed}ms)`)
  assert.equal(server.requests.length, 1, 'the request must have reached the server before timing out')
})

test('transcribe reports a timeout when the response body stalls after the 200 headers', async (t) => {
  const token = secretCanary('stt')
  const server = await startMockServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.write('{"text":"partial')
    // Deliberately never end the body: the deadline must abort the body read.
  })
  t.after(() => server.close())

  const { provider } = createProvider({
    url: server.url,
    secrets: { [STT_TOKEN_REF]: token },
    overrides: { sttTimeoutMs: 150 },
  })
  const started = performance.now()
  await assert.rejects(
    provider.transcribe({ audio: sttWav(0.1), language: 'auto' }, new AbortController().signal),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /HTTP STT request timed out after 150 ms/)
      assert.doesNotMatch(error.message, /invalid JSON/i)
      assert.equal(error.message.includes(token), false)
      return true
    },
  )
  const elapsed = performance.now() - started
  assert.ok(elapsed < 700, `timeout must abort a stalled body (took ${elapsed}ms)`)
  assert.equal(server.requests.length, 1)
})

test('transcribe preserves the caller abort reason while reading a stalled body', async (t) => {
  let markHeadersWritten!: () => void
  const headersWritten = new Promise<void>((resolve) => { markHeadersWritten = resolve })
  const server = await startMockServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.write('{"text":"partial')
    markHeadersWritten()
  })
  t.after(() => server.close())

  const { provider } = createProvider({
    url: server.url,
    overrides: { sttTimeoutMs: 10_000 },
  })
  const controller = new AbortController()
  const reason = new Error('qa cancelled while reading the body')
  const pending = provider.transcribe({ audio: sttWav(0.1), language: 'auto' }, controller.signal)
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

test('transcribe rejects with AbortError when the caller aborts an in-flight request', async (t) => {
  const token = secretCanary('stt')
  const server = await startMockServer(async (_request, response) => {
    await sleep(2_000, response)
    sendJson(response, { text: 'too late' })
  })
  t.after(() => server.close())

  const { provider } = createProvider({
    url: server.url,
    secrets: { [STT_TOKEN_REF]: token },
    overrides: { sttTimeoutMs: 10_000 },
  })
  const controller = new AbortController()
  const pending = provider.transcribe({ audio: sttWav(0.1), language: 'auto' }, controller.signal)
  const rejection = assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.equal(error.name, 'AbortError')
    assert.equal(error.message.includes(token), false)
    return true
  })

  await server.waitForRequest(1)
  const started = performance.now()
  controller.abort()
  await rejection
  assert.ok(performance.now() - started < 1_000, 'abort must settle promptly')
})

test('transcribe reports an unreachable server clearly and without the token', async () => {
  const port = await getClosedPort()
  const token = secretCanary('stt')
  const { provider } = createProvider({
    url: `http://127.0.0.1:${port}`,
    secrets: { [STT_TOKEN_REF]: token },
    overrides: { sttTimeoutMs: 5_000 },
  })
  const started = performance.now()
  await assert.rejects(
    provider.transcribe({ audio: sttWav(0.1), language: 'auto' }, new AbortController().signal),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /HTTP STT/i)
      assert.match(error.message, /request failed|fetch failed|ECONNREFUSED/i)
      assert.equal(error.message.includes(token), false)
      return true
    },
  )
  assert.ok(performance.now() - started < 4_000, 'connection refusal must not wait for the provider timeout')
})
