import { readdir } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const tests = []

async function collect(directory) {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error && error.code === 'ENOENT') return
    throw error
  }
  for (const entry of entries) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) await collect(full)
    else if (/\.test\.(ts|tsx|js|mjs)$/.test(entry.name)) tests.push(full)
  }
}

await collect(join(root, 'tests'))
if (tests.length === 0) {
  console.log('No tests found.')
  process.exit(0)
}

const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...tests], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
})
process.exit(result.status ?? 1)
