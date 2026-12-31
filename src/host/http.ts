/** Small HTTP, availability, and error helpers shared by both providers. */

interface ResponseDeadline {
  readonly timeoutSignal: AbortSignal
  readonly timeoutMs: number
  readonly label: string
  readonly callerSignal: AbortSignal | undefined
}

const responseDeadlines = new WeakMap<Response, ResponseDeadline>()

/** Read one secret reference, falling back to the process environment only without a credential service. */
export async function resolveSecret(ctx: any, ref: string): Promise<string | undefined> {
  const credentials = ctx.get?.('credentials')
  if (credentials !== undefined) {
    const hit = await credentials.resolve(ref)
    const value = hit?.value
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
  }
  const value = process.env[ref]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/** Headers with an optional Bearer token; no token means no Authorization header. */
export function requestHeaders(token: string | undefined, extra: Record<string, string> = {}): Record<string, string> {
  return token === undefined ? { ...extra } : { ...extra, Authorization: `Bearer ${token}` }
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause
    if (cause instanceof Error && cause.message !== '' && cause.message !== error.message) {
      return `${error.message}: ${cause.message}`
    }
    return error.message
  }
  return String(error)
}

/**
 * Fetch with caller cancellation and an independent timeout. Caller aborts keep
 * their reason; a timeout gets a provider-specific, secret-free diagnostic.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
  label: string,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signal = callerSignal === undefined ? timeoutSignal : AbortSignal.any([callerSignal, timeoutSignal])
  try {
    const response = await fetch(url, { ...init, signal })
    responseDeadlines.set(response, { timeoutSignal, timeoutMs, label, callerSignal })
    return response
  } catch (error) {
    if (callerSignal?.aborted === true) {
      throw callerSignal.reason ?? error
    }
    if (timeoutSignal.aborted) {
      throw new Error(`${label} request timed out after ${timeoutMs} ms`)
    }
    throw new Error(`${label} request failed: ${errorText(error)}`)
  }
}

/**
 * Re-throw a body read failure when the request timeout or caller cancellation
 * caused it. Otherwise return so the caller can report its own parse error.
 */
export function rethrowBodyFailure(response: Response, error: unknown): void {
  const deadline = responseDeadlines.get(response)
  if (deadline === undefined) return
  if (deadline.callerSignal?.aborted === true) {
    throw deadline.callerSignal.reason ?? error
  }
  if (deadline.timeoutSignal.aborted) {
    throw new Error(`${deadline.label} request timed out after ${deadline.timeoutMs} ms`)
  }
}

/** Read at most `limit` characters from an HTTP error body for a useful service diagnostic. */
export async function errorSnippet(response: Response, limit = 180): Promise<string> {
  let text = ''
  try {
    text = await response.text()
  } catch {
    return ''
  }
  try {
    const parsed = JSON.parse(text) as any
    const message = typeof parsed?.error === 'string'
      ? parsed.error
      : typeof parsed?.error?.message === 'string'
        ? parsed.error.message
        : typeof parsed?.message === 'string'
          ? parsed.message
          : ''
    if (message !== '') text = message
  } catch {
    // The body is plain text.
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, limit)
}

/** Replace secrets echoed by an upstream service before showing or logging a diagnostic. */
export function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let result = text
  for (const secret of secrets) {
    const value = secret?.trim()
    if (value === undefined || value.length < 3) continue
    result = result.split(value).join('[redacted]')
    const encoded = encodeURIComponent(value)
    if (encoded !== value) result = result.split(encoded).join('[redacted]')
  }
  return result
}

/** A notification-producing value source for DSH availability contracts. */
export interface AvailabilitySource<T> {
  snapshot(): T
  subscribe(listener: () => void): () => void
  notify(): void
}

/** Create a lazy availability source; `read` runs on every snapshot, never at registration. */
export function createAvailability<T>(read: () => T): AvailabilitySource<T> {
  const listeners = new Set<() => void>()
  return {
    snapshot: read,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    notify() {
      for (const listener of [...listeners]) {
        try {
          listener()
        } catch {
          // A subscriber must not prevent other subscribers from being notified.
        }
      }
    },
  }
}
