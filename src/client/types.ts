/**
 * Client-local type surface for the DSH 0.4.0-rc.1 browser APIs this package touches.
 *
 * The package declares no runtime dependency on the DSH client packages, so the
 * shapes used by the editor, speech, read-aloud, settings, and credentials
 * remotes are restated here. They mirror the generated Remote contracts of the
 * installed release; every value that crosses the wire is validated by the Host.
 */

/** A revision-guarded draft insertion point captured before the microphone starts. */
export interface TokenSpan {
  readonly start: number
  readonly end: number
  readonly draftRev: number
}

/** Stable failure object carried by every generated Remote method. */
export interface RemoteFailure {
  readonly code: string
  readonly message: string
  readonly details?: unknown
}

/** Result of a generated Remote call. */
export type RemoteResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: RemoteFailure }

/** Minimal observable store shape the Client Slot runtime binds into `use<Name>` hooks. */
export interface SnapshotStore<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

// ---- speech namespace (@deepseek-ai/dsh-experimental-api-speech-to-text) ----

export interface SpeechSelection {
  readonly mode: 'auto' | 'explicit'
  readonly providerId: string
  readonly language: string
}

export interface SpeechSelectionPatch {
  readonly providerId?: string
  readonly language?: string
}

export interface SpeechPreparationState {
  readonly phase: string
  readonly message?: string
  readonly reason?: string
  readonly step?: string
}

export interface SpeechProviderView {
  readonly id: string
  readonly name: string
  readonly location: 'host-local' | 'cloud'
  readonly languages: readonly string[]
  readonly preparation: SpeechPreparationState
}

export interface SpeechCatalog {
  readonly maxAudioBytes: number
  readonly maxDurationSeconds: number
  readonly providers: readonly SpeechProviderView[]
  readonly selection: SpeechSelection
}

export interface TranscriptionRequest {
  readonly audioBase64: string
  readonly providerId?: string
  readonly language?: string
}

export interface Transcript {
  readonly text: string
  readonly audioSeconds: number
  readonly inferenceSeconds: number
}

// ---- readAloud namespace (@deepseek-ai/dsh-read-aloud) ----

export interface SynthesisFacts {
  readonly voices: readonly string[]
  readonly voice: string
  readonly sampleRate: number
}

export interface ReadAloudStatus {
  readonly state: 'ready' | 'sign-in-required' | 'unavailable'
  readonly synthesis?: SynthesisFacts
}

// ---- settings namespace (@deepseek-ai/dsh-settings) ----

export interface SettingsNamespaceView {
  readonly ns: string
  readonly value: unknown
  readonly user?: unknown
  readonly schema?: unknown
  readonly revision: number
  readonly applies?: string
  readonly autoGenerate?: boolean
  readonly secrets?: readonly { readonly path: readonly string[]; readonly set: boolean }[]
}

export interface SettingsDescribeValue {
  readonly writable: boolean
  readonly hasDocument: boolean
  readonly namespaces: readonly SettingsNamespaceView[]
}

export type SettingsPathOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
  | { readonly op: 'unset'; readonly path: readonly string[] }

// ---- credentials namespace (@deepseek-ai/dsh-credentials) ----

export interface CredentialInfo {
  readonly configured: boolean
  readonly writable: boolean
  readonly source?: string
  readonly masked?: string
}

export type CredentialMap = Readonly<Record<string, CredentialInfo>>

// ---- Client-side mirrors of Host readiness ----

export interface SpeechReadiness {
  readonly catalog: SpeechCatalog | null
  readonly connected: boolean
  readonly error: string | null
}

export interface ReadAloudReadiness {
  readonly status: ReadAloudStatus | null
  readonly connected: boolean
  readonly error: string | null
}

/** Host facts and verbs injected into the composer microphone. */
export interface VoiceInputInjected {
  hooks: {
    readiness: SnapshotStore<SpeechReadiness>
  }
  transcribe: (request: TranscriptionRequest, signal: AbortSignal) => Promise<RemoteResult<Transcript>>
}

/** Runtime props of the `conversation.input.activity` occupant. */
export interface VoiceInputProps extends Omit<VoiceInputInjected, 'hooks'> {
  useReadiness: <S>(selector: (value: SpeechReadiness) => S) => S
  sessionId?: string
  locked?: boolean
  onActiveChange: (active: boolean) => void
  inputActions: {
    captureInsertion(): TokenSpan
    insertText(text: string, span: TokenSpan): boolean
  }
  /** Session-scoped access hook (`useAccess('speech/transcribe')`). */
  useAccess?: (action: string) => boolean
  t: (key: string, params?: Record<string, unknown>) => string
}

/** Host facts and verbs injected into the bundle configuration panel. */
export interface SettingsInjected {
  hooks: {
    readiness: SnapshotStore<SpeechReadiness>
    readAloud: SnapshotStore<ReadAloudReadiness>
  }
  describeSettings: () => Promise<RemoteResult<SettingsDescribeValue>>
  mutateSettings: (
    ns: string,
    ops: readonly SettingsPathOp[],
    expectedRevision: number,
  ) => Promise<RemoteResult<SettingsNamespaceView>>
  describeCredentials: (refs: readonly string[]) => Promise<RemoteResult<CredentialMap>>
  setCredential: (ref: string, value: string) => Promise<RemoteResult<void>>
  unsetCredential: (ref: string) => Promise<RemoteResult<void>>
  configureSpeech: (patch: SpeechSelectionPatch) => Promise<RemoteResult<void>>
  configureVoice: (voice: string) => Promise<RemoteResult<void>>
}

/** Runtime props of the `plugins.bundle.config` key `ds-vox` occupant. */
export interface SettingsPanelProps extends Omit<SettingsInjected, 'hooks'> {
  useReadiness: <S>(selector: (value: SpeechReadiness) => S) => S
  useReadAloud: <S>(selector: (value: ReadAloudReadiness) => S) => S
  view?: string
  t: (key: string, params?: Record<string, unknown>) => string
}
