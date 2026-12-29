import { type ChildProcess, spawn } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SignJWT, exportSPKI, generateKeyPair } from 'jose'
import { WebSocket } from 'ws'

export type ReceivedEvent = { id: string; type: string; ts: string; data: Record<string, unknown> }

type TokenOptions = {
  ttl?: string
  issuer?: string
  audience?: string
  jti?: string
  key?: CryptoKey
  role?: 'host' | 'participant'
  name?: string
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))))
    })
  })
}

function startWebhookReceiver(secret: string, events: ReceivedEvent[]): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const expected = `v1=${createHmac('sha256', secret).update(`${req.headers['x-nops-timestamp']}.${body}`).digest('hex')}`
      if (req.headers['x-nops-signature'] !== expected) {
        res.writeHead(401).end()
        return
      }
      events.push(JSON.parse(body) as ReceivedEvent)
      res.writeHead(204).end()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({ server, url: `http://127.0.0.1:${port}/events` })
    })
  })
}

export class TestClient {
  readonly notifications: { method: string; data: Record<string, unknown> }[] = []
  readonly closed: Promise<number>
  private nextId = 1
  private pending = new Map<number, (reply: { ok: boolean; data?: any; error?: string }) => void>()

  private constructor(readonly socket: WebSocket) {
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString())
      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        this.pending.get(msg.id)!(msg)
        this.pending.delete(msg.id)
      } else if (!('id' in msg)) {
        this.notifications.push(msg)
      }
    })
    this.closed = new Promise((resolve) => socket.on('close', (code) => resolve(code)))
  }

  static connect(url: string, autoPong = true): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, { autoPong })
      socket.once('open', () => resolve(new TestClient(socket)))
      socket.once('error', reject)
    })
  }

  request(method: string, data: unknown = {}) {
    const id = this.nextId++
    return new Promise<{ ok: boolean; data?: any; error?: string }>((resolve) => {
      this.pending.set(id, resolve)
      this.socket.send(JSON.stringify({ id, method, data }))
    })
  }

  sendRaw(text: string) {
    this.socket.send(text)
  }

  async waitForNotification(method: string, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const found = this.notifications.find((n) => n.method === method)
      if (found) return found
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error(`no ${method} notification within ${timeoutMs}ms`)
  }

  close() {
    this.socket.close()
  }
}

export type Sfu = Awaited<ReturnType<typeof startSfuOnce>>

export async function startSfu(extraEnv: Record<string, string> = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await startSfuOnce(extraEnv)
    } catch (err) {
      if (attempt >= 5 || !String(err).includes('address already in use')) throw err
    }
  }
}

async function startSfuOnce(extraEnv: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'nops-sfu-test-'))
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true })
  const publicKeyPath = join(dir, 'join-token.public.pem')
  await writeFile(publicKeyPath, await exportSPKI(publicKey))

  const internalSecret = randomBytes(32).toString('hex')
  const webhookSecret = randomBytes(32).toString('hex')
  const events: ReceivedEvent[] = []
  const receiver = await startWebhookReceiver(webhookSecret, events)
  const [wsPort, internalPort] = await Promise.all([freePort(), freePort()])
  const rtcPort = 20000 + Math.floor(Math.random() * 10000)

  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    env: {
      PATH: process.env.PATH,
      NUM_WORKERS: '1',
      MEDIASOUP_LOG_LEVEL: 'error',
      RTC_LISTEN_IP: '127.0.0.1',
      RTC_PORT: String(rtcPort),
      WS_PORT: String(wsPort),
      INTERNAL_PORT: String(internalPort),
      INTERNAL_API_SECRET: internalSecret,
      JOIN_TOKEN_PUBLIC_KEY_PATH: publicKeyPath,
      MAIN_API_WEBHOOK_URL: receiver.url,
      MAIN_API_WEBHOOK_SECRET: webhookSecret,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let output = ''
  child.stdout?.on('data', (chunk) => (output += chunk))
  child.stderr?.on('data', (chunk) => (output += chunk))
  await new Promise<void>((resolve, reject) => {
    const timer = setInterval(() => {
      if (output.includes('Internal API listening')) {
        clearInterval(timer)
        resolve()
      } else if (child.exitCode !== null) {
        clearInterval(timer)
        receiver.server.close()
        void rm(dir, { recursive: true, force: true })
        reject(new Error(`SFU exited during startup:\n${output}`))
      }
    }, 50)
  })

  const internalUrl = `http://127.0.0.1:${internalPort}`

  return {
    wsUrl: `ws://127.0.0.1:${wsPort}`,
    internalUrl,
    internalSecret,
    events,
    output: () => output,
    pid: child.pid,

    async api(method: string, path: string, body?: unknown, secret = internalSecret) {
      const res = await fetch(`${internalUrl}${path}`, {
        method,
        headers: {
          ...(secret ? { authorization: `Bearer ${secret}` } : {}),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
      const text = await res.text()
      return { status: res.status, body: text ? JSON.parse(text) : undefined }
    },

    token(roomId: string, userId: string, options: TokenOptions = {}) {
      return new SignJWT({
        room: roomId,
        ...(options.role ? { role: options.role } : {}),
        ...(options.name ? { name: options.name } : {}),
      })
        .setProtectedHeader({ alg: 'EdDSA' })
        .setSubject(userId)
        .setIssuer(options.issuer ?? 'nops-main-api')
        .setAudience(options.audience ?? 'nops-sfu')
        .setIssuedAt()
        .setExpirationTime(options.ttl ?? '60s')
        .setJti(options.jti ?? randomUUID())
        .sign(options.key ?? privateKey)
    },

    connect(autoPong = true) {
      return TestClient.connect(`ws://127.0.0.1:${wsPort}`, autoPong)
    },

    async join(roomId: string, userId: string, options: TokenOptions = {}) {
      const client = await TestClient.connect(`ws://127.0.0.1:${wsPort}`)
      const reply = await client.request('join', { token: await this.token(roomId, userId, options) })
      if (!reply.ok) throw new Error(`join failed: ${reply.error}`)
      return client
    },

    async stop() {
      child.kill('SIGTERM')
      await new Promise((resolve) => (child.exitCode !== null ? resolve(null) : child.once('exit', resolve)))
      receiver.server.close()
      await rm(dir, { recursive: true, force: true })
    },
  }
}

export async function eventually<T>(check: () => T | undefined, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = check()
    if (value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`condition not met within ${timeoutMs}ms`)
}
