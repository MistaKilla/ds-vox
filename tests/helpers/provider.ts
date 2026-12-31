/** Shared fakes for provider tests: controlled config, credential service, and secret canaries. */
import { randomUUID } from 'node:crypto'
import type { VoxConfigValues } from '../../src/shared/contract.ts'

export function testConfig(overrides: Partial<VoxConfigValues> = {}): VoxConfigValues {
  return {
    sttEnabled: true,
    sttUrl: '',
    sttPath: '/inference',
    sttModel: '',
    sttTimeoutMs: 60_000,
    ttsEnabled: true,
    ttsUrl: '',
    ttsPath: '/v1/audio/speech',
    ttsModel: 'default',
    ttsVoices: ['default'],
    ttsTimeoutMs: 120_000,
    ...overrides,
  }
}

/** A unique, obviously fake credential; never a real token. */
export function secretCanary(prefix: string): string {
  return `${prefix}-${randomUUID()}-canary`
}

export interface FakeCredentialContext {
  readonly ctx: any
  readonly resolvedRefs: string[]
}

/**
 * Fake ctx whose credentials service resolves only the references present in `secrets`.
 * Presence of the service suppresses the environment fallback, so tests never read real env tokens.
 */
export function fakeCredentialContext(secrets: Record<string, string | undefined> = {}): FakeCredentialContext {
  const resolvedRefs: string[] = []
  const ctx = {
    get(name: string) {
      if (name !== 'credentials') return undefined
      return {
        async resolve(ref: string) {
          resolvedRefs.push(ref)
          const value = secrets[ref]
          return value === undefined ? undefined : { value }
        },
      }
    },
  }
  return { ctx, resolvedRefs }
}
