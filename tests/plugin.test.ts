import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Config, apply } from '../src/host/index.ts'

interface FakeHost {
  ctx: any
  registrations: Map<string, any>
  handlers: Map<string, () => void>
  unregistered: string[]
  dispose(): void
}

function createFakeHost(): FakeHost {
  const registrations = new Map<string, any>()
  const handlers = new Map<string, () => void>()
  const unregistered: string[] = []
  const cleanups: (() => void)[] = []

  const ctx = {
    effect(factory: () => (() => void) | void) {
      const cleanup = factory()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
    on(event: string, handler: () => void) {
      handlers.set(event, handler)
      return () => {
        if (handlers.get(event) === handler) handlers.delete(event)
      }
    },
    speechToText: {
      register(provider: any) {
        const key = `stt:${provider.info.id}`
        registrations.set(key, provider)
        return () => {
          registrations.delete(key)
          unregistered.push(key)
        }
      },
    },
    textToSpeech: {
      register(provider: any) {
        const key = `tts:${provider.info.id}`
        registrations.set(key, provider)
        return () => {
          registrations.delete(key)
          unregistered.push(key)
        }
      },
    },
  }

  return {
    ctx,
    registrations,
    handlers,
    unregistered,
    dispose() {
      while (cleanups.length > 0) cleanups.pop()!()
    },
  }
}

const BASE_RAW_CONFIG = {
  sttEnabled: true,
  sttUrl: '',
  sttPath: '/inference',
  sttTimeoutMs: 60_000,
  ttsEnabled: true,
  ttsUrl: '',
  ttsPath: '/v1/audio/speech',
  ttsTimeoutMs: 120_000,
}

test('apply registers the Whisper and Silero providers and removes them on disposal', () => {
  const host = createFakeHost()
  apply(host.ctx, { ...BASE_RAW_CONFIG })

  assert.deepEqual(
    [...host.registrations.keys()].sort(),
    ['stt:vox-whisper', 'tts:vox-silero'],
  )
  const whisper = host.registrations.get('stt:vox-whisper')
  const silero = host.registrations.get('tts:vox-silero')
  assert.equal(whisper.preparation.snapshot().phase, 'failed')
  assert.equal(silero.availability.snapshot().phase, 'failed')

  host.dispose()
  assert.equal(host.registrations.size, 0)
  assert.deepEqual([...host.unregistered].sort(), ['stt:vox-whisper', 'tts:vox-silero'])
  assert.equal(host.handlers.size, 0, 'the loader volatile-update listener must be disposed')
})

test('apply refreshes both providers when the loader reports a volatile update', () => {
  const rawConfig = { ...BASE_RAW_CONFIG }
  const host = createFakeHost()
  apply(host.ctx, rawConfig)
  const whisper = host.registrations.get('stt:vox-whisper')
  const silero = host.registrations.get('tts:vox-silero')

  let whisperNotifications = 0
  let sileroNotifications = 0
  const unsubscribeWhisper = whisper.preparation.subscribe(() => { whisperNotifications++ })
  const unsubscribeSilero = silero.availability.subscribe(() => { sileroNotifications++ })

  const update = host.handlers.get('loader/volatile-update')
  assert.ok(update !== undefined, 'apply must listen for loader/volatile-update')

  rawConfig.sttUrl = 'http://127.0.0.1:9'
  rawConfig.ttsUrl = 'http://127.0.0.1:9'
  update()

  assert.equal(whisperNotifications, 1)
  assert.equal(sileroNotifications, 1)
  assert.deepEqual(whisper.preparation.snapshot(), { phase: 'ready' })
  assert.deepEqual(silero.availability.snapshot(), { phase: 'ready' })

  unsubscribeWhisper()
  unsubscribeSilero()
  host.dispose()
})

test('apply reads Config volatile wrappers passed by the Loader', () => {
  const resolved = Config({
    sttUrl: 'http://127.0.0.1:9',
    ttsUrl: 'http://127.0.0.1:9',
  })
  const host = createFakeHost()
  apply(host.ctx, resolved)
  assert.deepEqual(host.registrations.get('stt:vox-whisper').preparation.snapshot(), { phase: 'ready' })
  assert.deepEqual(host.registrations.get('tts:vox-silero').availability.snapshot(), { phase: 'ready' })
  host.dispose()
})
