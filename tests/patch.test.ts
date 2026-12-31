import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('the bundle patch defaults speech recognition to Russian', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const block = patch.slice(patch.indexOf('id: ds-vox-speech-to-text'))
  assert.match(block, /^[ \t]*language: ru[ \t]*$/m)
})
