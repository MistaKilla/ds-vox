import { mkdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const path = (relative) => resolve(root, relative)

await rm(path('lib'), { recursive: true, force: true })
await mkdir(path('lib'), { recursive: true })

await build({
  absWorkingDir: path('.'),
  entryPoints: ['src/host/index.ts'],
  outfile: 'lib/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  logLevel: 'info',
})

const client = await build({
  absWorkingDir: path('.'),
  entryPoints: ['src/client/index.tsx'],
  outfile: 'client.tmp.cjs',
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'zod'],
  loader: { '.css': 'text' },
  logLevel: 'info',
})

const cjs = client.outputFiles.find((file) => file.path.endsWith('client.tmp.cjs'))?.text
if (!cjs) throw new Error('Client bundle produced no output')

const wrapped = [
  'window.__ModuleLoader__.load({',
  "  id: 'ds-vox',",
  '  factory(require) {',
  '    var module = { exports: {} };',
  '    var exports = module.exports;',
  cjs,
  '    return module.exports;',
  '  },',
  '});',
  '',
].join('\n')

await writeFile(path('lib/client.js'), wrapped, 'utf8')
