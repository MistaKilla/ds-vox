/** Host half of ds-vox: compose DSH speech registries with Whisper and Silero providers. */
import { Config, readConfig } from './config.ts'
import { createSileroProvider } from './silero.ts'
import { createWhisperProvider } from './whisper.ts'

export { Config }
export { buildEndpoint, readConfig } from './config.ts'
export { createSileroProvider } from './silero.ts'
export { createWhisperProvider } from './whisper.ts'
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
  const whisper = createWhisperProvider(deps)
  const silero = createSileroProvider(deps)

  ctx.effect(() => ctx.on('loader/volatile-update', () => {
    whisper.refresh()
    silero.refresh()
  }))

  ctx.effect(() => {
    const unregister = ctx.speechToText.register(whisper.provider)
    return () => unregister()
  })

  ctx.effect(() => {
    const unregister = ctx.textToSpeech.register(silero.provider)
    return () => unregister()
  })
}
