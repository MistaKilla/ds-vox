import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { STT_TOKEN_REF, TTS_TOKEN_REF } from '../src/shared/contract.ts'
import { secretCanary } from './helpers/provider.ts'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))
const hostSourceDir = join(repoRoot, 'src', 'host')

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(async (entry) => {
    const full = join(directory, entry.name)
    return entry.isDirectory() ? sourceFiles(full) : [full]
  }))
  return nested.flat()
}

test('src/host contains no hardcoded credentials or credential-bearing URLs', async () => {
  const patterns: { name: string; pattern: RegExp }[] = [
    { name: 'OpenAI-style key', pattern: /\bsk-[A-Za-z0-9_-]{16,}/ },
    { name: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
    { name: 'Slack token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
    { name: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
    { name: 'literal credential assignment', pattern: /(?:api[_-]?key|token|secret|password)\s*[:=]\s*['"`][A-Za-z0-9._~+/=-]{12,}['"`]/i },
    { name: 'literal Bearer token', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{12,}/i },
    { name: 'private key block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
    { name: 'URL with embedded credentials', pattern: /https?:\/\/[^\s/@:]+:[^\s/@]+@/ },
  ]

  const files = await sourceFiles(hostSourceDir)
  assert.ok(files.length >= 6, `expected the Host source files, found ${files.length}`)
  const offenders: string[] = []
  for (const file of files) {
    const text = await readFile(file, 'utf8')
    for (const { name, pattern } of patterns) {
      const match = pattern.exec(text)
      if (match !== null) {
        offenders.push(`${relative(repoRoot, file)} (${name}): ${match[0]}`)
      }
    }
  }
  assert.deepEqual(offenders, [], 'Host sources must not contain hardcoded credentials')
})

test('src/host/http.ts does not log headers, values or tokens', async () => {
  const source = await readFile(join(hostSourceDir, 'http.ts'), 'utf8')
  assert.ok(source.length > 0)
  const loggingPatterns: { name: string; pattern: RegExp }[] = [
    { name: 'console call', pattern: /\bconsole\s*\./ },
    { name: 'stdout write', pattern: /\bprocess\.stdout\s*\./ },
    { name: 'stderr write', pattern: /\bprocess\.stderr\s*\./ },
    { name: 'debug logger', pattern: /\b(?:debug|createLogger)\s*\(/ },
  ]
  for (const { name, pattern } of loggingPatterns) {
    assert.equal(pattern.test(source), false, `http.ts must not contain ${name}`)
  }
})

test('bundling the Host entry with credential canaries in the environment never embeds them', async () => {
  const sttCanary = secretCanary('stt-build')
  const ttsCanary = secretCanary('tts-build')
  const previousStt = process.env[STT_TOKEN_REF]
  const previousTts = process.env[TTS_TOKEN_REF]
  process.env[STT_TOKEN_REF] = sttCanary
  process.env[TTS_TOKEN_REF] = ttsCanary

  try {
    // Same Host bundle settings as scripts/build.mjs, but written in memory so the suite never races lib/.
    const result = await build({
      absWorkingDir: repoRoot,
      entryPoints: ['src/host/index.ts'],
      outfile: 'ds-vox-host-canary-bundle.js',
      bundle: true,
      write: false,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      sourcemap: false,
      logLevel: 'silent',
    })
    const output = result.outputFiles.map((file) => file.text).join('\n')
    assert.ok(output.length > 1_000, 'the Host bundle should be non-trivial')
    assert.equal(output.includes(sttCanary), false, 'the STT credential canary must not be bundled')
    assert.equal(output.includes(ttsCanary), false, 'the TTS credential canary must not be bundled')
  } finally {
    if (previousStt === undefined) delete process.env[STT_TOKEN_REF]
    else process.env[STT_TOKEN_REF] = previousStt
    if (previousTts === undefined) delete process.env[TTS_TOKEN_REF]
    else process.env[TTS_TOKEN_REF] = previousTts
  }
})
