/** Host half of ds-vox: compose DSH speech registries with HTTP speech providers. */
import { Config, readConfig } from './config.ts'
import { createHttpSttProvider } from './http-stt.ts'
import { createHttpTtsProvider } from './http-tts.ts'

export { Config }
export { buildEndpoint, normalizeVoices, readConfig } from './config.ts'
export { createHttpSttProvider } from './http-stt.ts'
export { createHttpTtsProvider } from './http-tts.ts'
export { parseWav, wavDurationSeconds } from './wav.ts'

export const name = 'ds-vox'
export const inject = ['speechToText', 'textToSpeech']

/**
 * Register both providers in the shared DSH registries. Their availability is
 * derived lazily from volatile settings, so saving settings never remounts the
 * plugin and an unconfigured side simply stays unavailable.
 */
export function apply(ctx: any, rawConfig: unknown): void {
  const getConfig = () => readConfig(rawConfig)
  const deps = { ctx, getConfig }
  const stt = createHttpSttProvider(deps)
  const tts = createHttpTtsProvider(deps)

  ctx.effect(() => ctx.on('loader/volatile-update', () => {
    stt.refresh()
    tts.refresh()
  }))

  ctx.effect(() => {
    const unregister = ctx.speechToText.register(stt.provider)
    return () => unregister()
  })

  ctx.effect(() => {
    const unregister = ctx.textToSpeech.register(tts.provider)
    return () => unregister()
  })
}
