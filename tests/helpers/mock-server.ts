/** Loopback HTTP mock server used by provider tests. Always binds port 0 on 127.0.0.1. */
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'

export interface RecordedRequest {
  readonly method: string
  readonly url: string
  readonly headers: IncomingHttpHeaders
  readonly body: Buffer
}

export interface MockResponseOptions {
  status?: number
  headers?: Record<string, string>
  body?: string | Uint8Array
}

export type MockHandler = (
  request: RecordedRequest,
  response: ServerResponse,
  index: number,
) => void | Promise<void>

export interface MockServer {
  readonly url: string
  readonly port: number
  readonly requests: RecordedRequest[]
  /** Resolve with the request with the given 1-based ordinal once it has been fully read. */
  waitForRequest(count: number): Promise<RecordedRequest>
  close(): Promise<void>
}

async function readBody(request: import('node:http').IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

/** Send a response unless the client has already gone away. */
export function sendResponse(response: ServerResponse, options: MockResponseOptions = {}): void {
  const { status = 200, headers = {}, body = '' } = options
  if (response.destroyed || response.writableEnded) return
  try {
    response.writeHead(status, headers)
    response.end(body)
  } catch {
    // The client can abort between the check and the write; that is expected in timeout tests.
  }
}

export function sendJson(response: ServerResponse, value: unknown, options: MockResponseOptions = {}): void {
  sendResponse(response, {
    status: options.status ?? 200,
    headers: { 'content-type': 'application/json', ...options.headers },
    body: JSON.stringify(value),
  })
}

/** A timer that also settles when the client closes the response, so no timer outlives its test. */
export function sleep(ms: number, response?: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      response?.off('close', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    response?.once('close', finish)
  })
}

export async function startMockServer(handler: MockHandler): Promise<MockServer> {
  const sockets = new Set<Socket>()
  const requests: RecordedRequest[] = []
  const waiters: { count: number; resolve: (request: RecordedRequest) => void }[] = []

  const record = (request: RecordedRequest): void => {
    requests.push(request)
    for (let index = waiters.length - 1; index >= 0; index--) {
      const waiter = waiters[index]!
      if (requests.length >= waiter.count) {
        waiters.splice(index, 1)
        waiter.resolve(requests[waiter.count - 1]!)
      }
    }
  }

  const server = createServer((incoming, response) => {
    void (async () => {
      try {
        const body = await readBody(incoming)
        const request: RecordedRequest = {
          method: incoming.method ?? '',
          url: incoming.url ?? '',
          headers: incoming.headers,
          body,
        }
        const index = requests.length
        record(request)
        await handler(request, response, index)
      } catch (error) {
        sendResponse(response, {
          status: 500,
          headers: { 'content-type': 'text/plain' },
          body: `mock handler failed: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    })()
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => { sockets.delete(socket) })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    throw new Error('Mock server did not report a TCP port')
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    port: address.port,
    requests,
    waitForRequest(count: number): Promise<RecordedRequest> {
      if (count < 1) throw new Error('Request ordinal starts at 1')
      if (requests.length >= count) return Promise.resolve(requests[count - 1]!)
      return new Promise((resolve) => { waiters.push({ count, resolve }) })
    },
    async close(): Promise<void> {
      for (const socket of sockets) socket.destroy()
      if (!server.listening) return
      await new Promise<void>((resolve) => { server.close(() => resolve()) })
    },
  }
}

/** Reserve an ephemeral loopback port and release it, yielding an address that refuses connections. */
export async function getClosedPort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      probe.off('error', reject)
      resolve()
    })
  })
  const address = probe.address()
  if (address === null || typeof address === 'string') {
    probe.close()
    throw new Error('Port probe did not report a TCP port')
  }
  const { port } = address
  await new Promise<void>((resolve, reject) => {
    probe.close((error) => { if (error) reject(error); else resolve() })
  })
  return port
}
