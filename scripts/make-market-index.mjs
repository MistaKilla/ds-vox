/**
 * Generate a DSH plugin index for a published npm release.
 *
 * The index format is documented in DSH docs/user/guide/plugin-market.md.
 * Run after `npm publish`, then serve this file together with the package on
 * any HTTPS static host. The icon is inlined so the index needs no extra file.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const path = (relative) => resolve(root, relative)

const manifest = JSON.parse(await readFile(path('package.json'), 'utf8'))
const en = JSON.parse(await readFile(path('locale/en.json'), 'utf8'))
const ru = JSON.parse(await readFile(path('locale/ru.json'), 'utf8'))
const icon = await readFile(path('icon.svg'))
const repositoryUrl = String(manifest.repository?.url ?? '')
  .replace(/^git\+/, '')
  .replace(/\.git$/, '')
const index = {
  format: 1,
  title: { en: 'DS Vox plugins', ru: 'Плагины DS Vox' },
  description: {
    en: 'Plugins for DeepSeek Harness by MistaKilla.',
    ru: 'Плагины для DeepSeek Harness от MistaKilla.',
  },
  plugins: [{
    name: manifest.name,
    title: { en: en.meta.title, ru: ru.meta.title },
    description: { en: en.meta.description, ru: ru.meta.description },
    icon: `data:image/svg+xml;base64,${icon.toString('base64')}`,
    author: manifest.author,
    homepage: manifest.homepage,
    repository: { url: repositoryUrl },
    versions: [{
      version: manifest.version,
      publishTimestamp: Math.floor(Date.now() / 1000),
      source: { type: 'npm' },
      engines: manifest.engines,
    }],
  }],
}

await mkdir(path('market'), { recursive: true })
await writeFile(path('market/index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
console.log('Wrote market/index.json')
