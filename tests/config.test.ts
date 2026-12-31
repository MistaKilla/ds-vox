import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Config, buildEndpoint, endpointReadiness, readConfig } from '../src/host/config.ts'

const CONFIG_FIELDS = [
  'sttEnabled',
  'sttUrl',
  'sttPath',
  'sttTimeoutMs',
  'ttsEnabled',
  'ttsUrl',
  'ttsPath',
  'ttsTimeoutMs',
] as const

const DEFAULTS = {
  sttEnabled: true,
  sttUrl: '',
  sttPath: '/inference',
  sttTimeoutMs: 60_000,
  ttsEnabled: true,
  ttsUrl: '',
  ttsPath: '/v1/audio/speech',
  ttsTimeoutMs: 120_000,
} as const

const CUSTOM = {
  sttEnabled: false,
  sttUrl: 'http://127.0.0.1:9001/base',
  sttPath: '/custom/inference',
  sttTimeoutMs: 12_345,
  ttsEnabled: false,
  ttsUrl: 'https://speech.example.test:9443/api',
  ttsPath: '/custom/speech',
  ttsTimeoutMs: 54_321,
} as const

test('Config declares every ds-vox field as a volatile schema entry', () => {
  const dict = (Config as any).dict as Record<string, any> | undefined
  assert.ok(dict !== undefined, 'Config must be an object schema with fields')
  assert.deepEqual(Object.keys(dict).sort(), [...CONFIG_FIELDS].sort())
  for (const field of CONFIG_FIELDS) {
    assert.equal(dict[field]?.meta?.volatile, true, `${field} must be marked volatile`)
  }
})

test('Config exposes schema defaults through volatile get() wrappers', () => {
  const resolved = Config({}) as Record<string, any>
  for (const field of CONFIG_FIELDS) {
    const wrapped = resolved[field]
    assert.equal(typeof wrapped?.get, 'function', `${field} must be a volatile reference`)
    assert.equal(wrapped.get(), DEFAULTS[field], `${field} default`)
  }
  assert.deepEqual(readConfig(resolved), DEFAULTS)
})

test('Config keeps provided values and rejects out-of-contract values', () => {
  const resolved = Config({ ...CUSTOM }) as Record<string, any>
  for (const field of CONFIG_FIELDS) {
    assert.equal(resolved[field]?.get(), CUSTOM[field], `${field} provided value`)
  }
  assert.deepEqual(readConfig(resolved), CUSTOM)

  assert.throws(() => Config({ sttPath: '' }), /sttPath|min/i)
  assert.throws(() => Config({ ttsPath: '' }), /ttsPath|min/i)
  assert.throws(() => Config({ sttTimeoutMs: 999 }), /sttTimeoutMs|min/i)
  assert.throws(() => Config({ ttsTimeoutMs: 600_001 }), /ttsTimeoutMs|max/i)
})

test('readConfig materializes plain configuration values', () => {
  assert.deepEqual(readConfig({ ...CUSTOM }), CUSTOM)
})

test('readConfig unwraps Loader volatile wrappers', () => {
  const wrapped = Object.fromEntries(
    Object.entries(CUSTOM).map(([field, value]) => [field, { get: () => value }]),
  )
  assert.deepEqual(readConfig(wrapped), CUSTOM)
})

test('readConfig falls back to defaults for missing or undefined values', () => {
  assert.deepEqual(readConfig({}), DEFAULTS)
  assert.deepEqual(readConfig(undefined), DEFAULTS)
  assert.deepEqual(
    readConfig({
      sttEnabled: { get: () => undefined },
      sttUrl: { get: () => undefined },
      sttPath: { get: () => undefined },
      sttTimeoutMs: { get: () => undefined },
      ttsEnabled: { get: () => undefined },
      ttsUrl: { get: () => undefined },
      ttsPath: { get: () => undefined },
      ttsTimeoutMs: { get: () => undefined },
    }),
    DEFAULTS,
  )
})

test('buildEndpoint joins the configured base URL and path, preserving an existing base path', () => {
  const cases: [string, string, string][] = [
    ['http://127.0.0.1:8080', '/inference', 'http://127.0.0.1:8080/inference'],
    ['http://127.0.0.1:8080/', 'inference', 'http://127.0.0.1:8080/inference'],
    ['https://speech.example.test', '/v1/audio/speech', 'https://speech.example.test/v1/audio/speech'],
    ['http://127.0.0.1:8080/base', '/inference', 'http://127.0.0.1:8080/base/inference'],
    ['http://127.0.0.1:8080/base/', '/inference', 'http://127.0.0.1:8080/base/inference'],
    ['http://127.0.0.1:8080/base/', '///v1/audio/speech', 'http://127.0.0.1:8080/base/v1/audio/speech'],
    ['  https://speech.example.test/api  ', '  /x  ', 'https://speech.example.test/api/x'],
  ]
  for (const [base, path, expected] of cases) {
    assert.equal(buildEndpoint(base, path), expected, `${base} + ${path}`)
  }
})

test('buildEndpoint refuses an empty base URL', () => {
  for (const base of ['', '   ']) {
    assert.throws(() => buildEndpoint(base, '/inference'), /not configured/i)
  }
})

test('buildEndpoint refuses a syntactically invalid base URL', () => {
  for (const base of ['not a url', 'http://', '://missing']) {
    assert.throws(() => buildEndpoint(base, '/inference'), /not a valid URL/i, base)
  }
})

test('buildEndpoint refuses non-http(s) schemes', () => {
  for (const base of [
    'ftp://example.test',
    'file:///tmp/audio',
    'ws://example.test',
    'data:text/plain,hello',
  ]) {
    assert.throws(() => buildEndpoint(base, '/inference'), /http or https/i, base)
  }
})

test('buildEndpoint refuses credentials embedded in the base URL without echoing them', () => {
  const withPassword = 'http://user:super-secret-password@example.test'
  assert.throws(
    () => buildEndpoint(withPassword, '/inference'),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /credentials/i)
      assert.equal(error.message.includes('super-secret-password'), false)
      assert.equal(error.message.includes(withPassword), false)
      return true
    },
  )
  assert.throws(() => buildEndpoint('http://user@example.test', '/inference'), /credentials/i)
})

test('buildEndpoint refuses an empty path', () => {
  for (const path of ['', '   ', '///']) {
    assert.throws(() => buildEndpoint('http://example.test', path), /path is empty/i, JSON.stringify(path))
  }
})

test('buildEndpoint refuses a path with a query string or fragment', () => {
  for (const path of [
    '/inference?x=1',
    '/inference#fragment',
    'inference?x=1',
    '?x=1',
    '#fragment',
  ]) {
    assert.throws(
      () => buildEndpoint('http://example.test', path),
      /query or fragment/i,
      path,
    )
  }
})

function failedMessage(result: ReturnType<typeof endpointReadiness>): string {
  assert.equal(result.phase, 'failed')
  return (result as { message: string }).message
}

test('endpointReadiness reports disabled and unconfigured endpoints as failed', () => {
  const disabled = endpointReadiness(false, 'http://example.test', '/inference', 'Whisper')
  assert.match(failedMessage(disabled), /Whisper/)
  assert.match(failedMessage(disabled), /disabled/i)

  const unconfigured = endpointReadiness(true, '', '/inference', 'Silero TTS')
  assert.match(failedMessage(unconfigured), /Silero TTS/)
  assert.match(failedMessage(unconfigured), /not configured/i)

  const blank = endpointReadiness(true, '   ', '/inference', 'Whisper')
  assert.match(failedMessage(blank), /not configured/i)
})

test('endpointReadiness reports a valid configured endpoint as ready', () => {
  for (const baseUrl of [
    'http://127.0.0.1:8080',
    'http://127.0.0.1:8080/base/',
    'https://speech.example.test',
  ]) {
    assert.deepEqual(
      endpointReadiness(true, baseUrl, '/inference', 'Whisper'),
      { phase: 'ready' },
      baseUrl,
    )
  }
})

test('endpointReadiness converts endpoint errors into failed diagnostics', () => {
  const cases: [string, string, RegExp][] = [
    ['not a url', '/inference', /not a valid URL/i],
    ['ftp://example.test', '/inference', /http or https/i],
    ['http://user:secret-password@example.test', '/inference', /credentials/i],
    ['http://example.test', '/inference?x=1', /query or fragment/i],
    ['http://example.test', '', /path is empty/i],
  ]
  for (const [baseUrl, path, expected] of cases) {
    const result = endpointReadiness(true, baseUrl, path, 'Whisper')
    assert.equal(result.phase, 'failed', `${baseUrl} ${path}`)
    const message = failedMessage(result)
    assert.match(message, expected)
    assert.equal(message.includes('secret-password'), false)
  }
})
