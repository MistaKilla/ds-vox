/**
 * Browser entry for ds-vox.
 *
 * The plugin mounts both generated Remotes itself (speech and read-aloud) and
 * supplies its own per-message read-aloud controls. The official voice-input
 * and read-aloud browser plugins are intentionally not part of the composition:
 * the official read-aloud action only decorates the closing message of a turn,
 * while this plugin decorates every durable assistant message.
 */
import { SETTINGS_NAMESPACE } from '../shared/contract.ts'
import { en, NS, ru } from './locales.ts'
import { READ_ALOUD_NODE_KIND, readAloudRowDefinition } from './read-aloud-node.ts'
import { createPcmPlayer, MessageReader } from './read-aloud-reader.ts'
import { ReadAloudRow, createStopReadingButton } from './read-aloud-row.tsx'
import { observeReadAloud, observeSpeech } from './stores.ts'
import { SettingsPanel } from './SettingsPanel.tsx'
import { VoiceInput } from './VoiceInput.tsx'
import readAloudRemote from './vendor/read-aloud-remote.ts'
import speechRemote from './vendor/speech-remote.ts'

/** Services that must exist before this browser plugin activates. */
export const inject = ['remote', 'slots', 'locale']

/** Register the locale, readiness mirrors, and browser contributions on one scope. */
function registerUi(scope: any): void {
  scope.effect(() => scope.locale.register(NS, { ru, en }), 'ds-vox: locale')

  const readiness = observeSpeech(scope, scope.remote)
  const readAloud = observeReadAloud(scope, scope.remote)

  const reader = new MessageReader({
    plan: async (target, signal) => {
      const result = await scope.remote.readAloud.plan(target, signal)
      if (!result.ok) throw result.error
      return result.value
    },
    synthesize: (request, signal) => scope.remote.readAloud.synthesize(request, signal),
    createPlayer: () => createPcmPlayer(),
  })
  scope.effect(() => () => { reader.dispose() }, 'ds-vox: read-aloud reader')

  // One small "read aloud" node follows every assistant message that has text,
  // including interim assistant updates which the built-in action row omits.
  scope.effect(
    () => scope.uiConversation.events.register(readAloudRowDefinition),
    'ds-vox: read-aloud conversation row',
  )
  scope.slots.inject('conversation.chat.node', () => scope.slots.register({
    name: 'conversation.chat.node',
    key: READ_ALOUD_NODE_KIND,
    locale: NS,
    inject: (sessionId: string) => ({
      hooks: { readAloud },
      readerState: reader.state,
      toggle: (messageId: string) => { reader.toggle({ sessionId, messageId }) },
    }),
  }, ReadAloudRow))

  // The one reader is shared by every Session: expose one stop button in every
  // composer toolbar so playback can never be lost off-screen.
  const StopReadingButton = createStopReadingButton(reader)
  scope.slots.inject('conversation.input.left', () => scope.slots.register({
    name: 'conversation.input.left',
    id: 'ds-vox-stop-reading',
    order: 50,
    locale: NS,
  }, StopReadingButton))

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
 * Mount both generated Remotes and the browser contributions.
 * @param ctx - Client runtime.
 * @returns a disposer that withdraws the UI, its streams, and the Remotes.
 */
export async function apply(ctx: any): Promise<() => Promise<void>> {
  const disposers: (() => Promise<void>)[] = []
  try {
    disposers.push(await ctx.remote.$mount(speechRemote))
    disposers.push(await ctx.remote.$mount(readAloudRemote))
    // Every Remote namespace read by the UI must be declared here: Cordis
    // throws when a child scope reads a namespace it did not inject, even when
    // the parent scope's `remote` service is present.
    const ui = ctx.inject([
      'remote:speech', 'remote:readAloud', 'remote:settings', 'remote:credentials',
      'slots', 'locale', 'uiConversation',
    ], (scope: any) => {
      registerUi(scope)
    })
    disposers.push(async () => { await ui.dispose() })
    await ui
  } catch (error) {
    for (const dispose of [...disposers].reverse()) await dispose()
    throw error
  }
  return async () => {
    for (const dispose of [...disposers].reverse()) await dispose()
  }
}
