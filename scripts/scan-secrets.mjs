/**
 * Lightweight secret scan for tracked repository files. It is a guard against
 * accidentally committing common credential formats, not a replacement for
 * GitHub secret scanning or a dedicated secret scanner.
 */
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const patterns = [
  { name: 'private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { name: 'OpenAI-style key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'non-empty ds-vox token assignment', re: /^[ \t]*(?:export[ \t]+)?DS_VOX_(?:STT|TTS)_TOKEN[ \t]*=[ \t]*['"]?[^\s'"#]+/m },
]

const binaryExtensions = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|wav|mp3|ogg|opus|flac|m4a|webm|tgz|zip|pyc)$/i

let files
try {
  files = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
    .split('\0').filter(Boolean))]
} catch {
  console.error('secret scan: cannot list git files; run it in the repository checkout')
  process.exit(2)
}

const findings = []
for (const file of files) {
  if (binaryExtensions.test(file) || file === 'package-lock.json') continue
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    continue
  }
  for (const { name, re } of patterns) {
    const match = re.exec(text)
    if (match === null) continue
    const line = text.slice(0, match.index).split('\n').length
    findings.push(`${file}:${line}: ${name}`)
  }
}

if (findings.length > 0) {
  console.error('secret scan failed:')
  for (const finding of findings) console.error(`  ${finding}`)
  process.exit(1)
}

console.log(`secret scan passed (${files.length} tracked files checked)`)
