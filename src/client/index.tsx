/**
 * Browser entry for ds-vox.
 *
 * The generated speech Remote is mounted by this package (the official
 * voice-input UI is intentionally not part of the composition). The composer
 * microphone and the bundle configuration panel register after `remote:speech`
 * and `remote:readAloud` exist, so the read-aloud UI that mounts its namespace
 * and this plugin can activate in any order.
 */
import { SETTINGS_NAMESPACE } from '../shared/contract.ts'
import { en, NS, ru } from './locales.ts'
import { observeReadAloud, observeSpeech } from './stores.ts'
import { SettingsPanel } from './SettingsPanel.tsx'
import { VoiceInput } from './VoiceInput.tsx'
import speechRemote from './vendor/speech-remote.ts'

/** Services that must exist before this browser plugin activates. */
export const inject = ['remote', 'slots', 'locale']

/** Register the locale, readiness mirrors, and both UI slot occupants on one scope. */
function registerUi(scope: any): void {
  scope.effect(() => scope.locale.register(NS, { ru, en }), 'ds-vox: locale')

  const readiness = observeSpeech(scope, scope.remote)
  const readAloud = observeReadAloud(scope, scope.remote)

  const voice = {
    hooks: { readiness },
    transcribe: (request: unknown, signal: AbortSignal) => scope.remote.speech.transcribe(request, signal),
  }
  const settings = {
    hooks: { readiness, readAloud },
    describeSettings: () => scope.remote.settings.describe(),
    mutateSettings: (ns: string, ops: readonly unknown[], expectedRevision: number) =>
      scope.remote.settings.mutate(ns, ops, expectedRevision),
    describeCredentials: (refs: readonly string[]) => scope.remote.credentials.describe(refs),
    setCredential: (ref: string, value: string) => scope.remote.credentials.set(ref, value),
    unsetCredential: (ref: string) => scope.remote.credentials.unset(ref),
    configureSpeech: (patch: unknown) => scope.remote.speech.configure(patch),
    configureVoice: (voice: string) => scope.remote.readAloud.configure({ voice }),
  }

  // The official microphone occupied this single slot; ds-vox replaces it with
  // its own Whisper-specific control while the official voice-input UI stays off.
  scope.slots.inject('conversation.input.activity', () => scope.slots.register({
    name: 'conversation.input.activity',
    locale: NS,
    inject: () => voice,
  }, VoiceInput))

  scope.slots.inject('plugins.bundle.config', () => scope.slots.register({
    name: 'plugins.bundle.config',
    key: SETTINGS_NAMESPACE,
    locale: NS,
    inject: () => settings,
  }, SettingsPanel))
}

/**
 * Mount the speech Remote contribution and both browser UI contributions.
 * @param ctx - Client runtime.
 * @returns a disposer that withdraws the UI, its readiness streams, and the Remote.
 */
export async function apply(ctx: any): Promise<() => Promise<void>> {
  const disposeRemote = await ctx.remote.$mount(speechRemote)
  // Every Remote namespace read by the UI must be declared here: Cordis throws
  // when a child scope reads a namespace it did not inject, even when the
  // parent scope's `remote` service is present.
  const ui = ctx.inject([
    'remote:speech', 'remote:readAloud', 'remote:settings', 'remote:credentials',
    'slots', 'locale',
  ], (scope: any) => {
    registerUi(scope)
  })
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    await disposeRemote()
    throw error
  }
  return async () => {
    await ui.dispose()
    await disposeRemote()
  }
}
