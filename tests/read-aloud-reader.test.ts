import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MessageReader, type PcmPlayer, type ReadingPlan } from '../src/client/read-aloud-reader.ts'

const pcm = Buffer.from([0, 0, 1, 0, 2, 0, 3, 0]).toString('base64')

interface Player extends PcmPlayer {
  readonly enqueued: Uint8Array[]
  closed: boolean
}

function player(bufferedSeconds = 1): Player {
  return {
    enqueued: [],
    closed: false,
    enqueue(bytes) { this.enqueued.push(bytes) },
    bufferedSeconds: () => bufferedSeconds,
    close() { this.closed = true },
  }
}

const plan: ReadingPlan = {
  seq: 5,
  segments: [{ start: 0, end: 4 }],
  dispatchBelowMs: 15_000,
  sampleRate: 48_000,
  voice: 'default',
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

test('MessageReader starts a message at its first segment and stops on the second toggle', async () => {
  const audio = player()
  let plans = 0
  const reader = new MessageReader({
    plan: async () => { plans++; return { ...plan, segments: [{ start: 3, end: 7 }] } },
    synthesize: async function* () { yield { pcm } },
    createPlayer: () => audio,
  })

  reader.toggle({ sessionId: 'session-1', messageId: 'message-1' })
  await tick()
  const active = reader.state.getSnapshot()
  assert.equal(active.reading?.messageId, 'message-1')
  assert.equal(active.reading?.phase, 'playing')
  assert.equal(audio.enqueued.length, 1)
  assert.equal(plans, 1)

  reader.toggle({ sessionId: 'session-1', messageId: 'message-1' })
  await tick()
  assert.equal(reader.state.getSnapshot().reading, null)
  assert.equal(audio.closed, true)
  assert.equal(plans, 1, 'clicking the active message stops it instead of starting another read')
})

test('MessageReader reports no-text and synthesis failures as inline notices', async () => {
  const noText = new MessageReader({
    plan: async () => ({ ...plan, segments: [] }),
    synthesize: async function* () {},
    createPlayer: () => player(0),
  })
  noText.toggle({ sessionId: 'session-1', messageId: 'empty' })
  await tick()
  assert.equal(noText.state.getSnapshot().reading, null)
  assert.equal(noText.state.getSnapshot().notice?.kind, 'no-text')
  assert.equal(noText.state.getSnapshot().notice?.messageId, 'empty')

  const failed = new MessageReader({
    plan: async () => plan,
    synthesize: async function* () { throw new Error('TTS is down') },
    createPlayer: () => player(0),
  })
  failed.toggle({ sessionId: 'session-1', messageId: 'broken' })
  await tick()
  assert.equal(failed.state.getSnapshot().reading, null)
  assert.equal(failed.state.getSnapshot().notice?.kind, 'failed')
  assert.match(failed.state.getSnapshot().notice?.detail ?? '', /TTS is down/)
})

test('a new click after a failure starts the message from the beginning again', async () => {
  const requests: Array<{ start: number; end: number }> = []
  let shouldFail = true
  const reader = new MessageReader({
    plan: async () => ({ ...plan, segments: [{ start: 3, end: 7 }] }),
    synthesize: async function* (request) {
      requests.push({ start: request.start, end: request.end })
      if (shouldFail) {
        shouldFail = false
        throw new Error('first attempt fails')
      }
      yield { pcm }
    },
    createPlayer: () => player(0),
  })

  reader.toggle({ sessionId: 'session-1', messageId: 'retry' })
  await tick()
  assert.equal(reader.state.getSnapshot().notice?.kind, 'failed')

  reader.toggle({ sessionId: 'session-1', messageId: 'retry' })
  await tick()
  assert.deepEqual(requests, [{ start: 3, end: 7 }, { start: 3, end: 7 }])
  assert.equal(reader.state.getSnapshot().notice, null)
})
