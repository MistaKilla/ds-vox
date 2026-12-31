import { test } from 'node:test'
import assert from 'node:assert/strict'
import { READ_ALOUD_NODE_KIND, readAloudRowDefinition } from '../src/client/read-aloud-node.ts'

function assistantEvent(content: unknown[], seq = 10) {
  return {
    type: 'assistant/message',
    seq,
    data: {
      turn: 2,
      step: 3,
      message: { id: 'message-1', content },
    },
  }
}

test('the read-aloud conversation node matches every readable assistant message', () => {
  const event = assistantEvent([{ type: 'text', text: 'Промежуточное обновление' }])
  assert.deepEqual(readAloudRowDefinition.match(event), { id: 'message-1', role: 'start' })
  assert.equal(readAloudRowDefinition.match({ ...event, type: 'user/message' }), null)
  assert.equal(readAloudRowDefinition.match(assistantEvent([{ type: 'text', text: '   ' }])), null)
  assert.equal(readAloudRowDefinition.match(assistantEvent([{ type: 'tool-call', name: 'bash' }])), null)
})

test('the read-aloud conversation node renders at turn level after its message', () => {
  const event = assistantEvent([{ type: 'text', text: 'Ответ' }], 42)
  const match = { event, role: 'start' as const, location: { kind: 'session' as const } }
  const state = readAloudRowDefinition.start({}, match)

  assert.deepEqual(state, { messageId: 'message-1', seq: 42, turn: 2, step: 3 })
  assert.equal(readAloudRowDefinition.update({ state }, match as any), state)

  const node = readAloudRowDefinition.buildViewNode({
    key: 'conversation-key',
    id: 'message-1',
    start: match,
    matches: [match],
    state,
    current: new Map(),
  })
  assert.equal(node.kind, READ_ALOUD_NODE_KIND)
  assert.equal(node.target, 'chat')
  assert.equal(node.key, 'conversation-key')
  assert.equal(node.anchorSeq, 42.05)
  assert.equal(node.groupTree, 'turn')
  assert.equal(node.visibility, 'visible')
  assert.deepEqual(node.data, state)
})
