import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { SignJWT, exportPKCS8, exportSPKI, generateKeyPair, importPKCS8 } from 'jose'

const host = process.env.INTERNAL_HOST || '127.0.0.1'
const port = process.env.INTERNAL_PORT || '4480'
const secret = process.env.INTERNAL_API_SECRET
const keyDir = 'dev/keys'
const privateKeyPath = `${keyDir}/join-token.private.pem`
const publicKeyPath = `${keyDir}/join-token.public.pem`
const clientUrl = process.env.TEST_CLIENT_URL || 'http://localhost:5173'
const turnUrls = (process.env.TURN_URLS || '')
  .split(',')
  .map((url) => url.trim())
  .filter(Boolean)
const turnSecret = process.env.TURN_SHARED_SECRET

function iceServersFor(userId: string, ttlSeconds = 600) {
  if (turnUrls.length === 0 || !turnSecret) return undefined
  const username = `${Math.floor(Date.now() / 1000) + ttlSeconds}:${userId}`
  const credential = createHmac('sha1', turnSecret).update(username).digest('base64')
  return [{ urls: turnUrls, username, credential }]
}

const usage = `usage: npm run fake-api -- <command>
  list                          list rooms and peers
  create <roomId> [maxPeers] [minutes]   create a room, optionally with its own user and time limit
  close <roomId>                close a room, everyone is removed
  kick <roomId> <peerId>        remove one peer
  keygen                        create the dev Ed25519 key pair in ${keyDir}/
  token <roomId> <userId> [ttl] [role] [name]
                                sign a join token (ttl in seconds, default 60; role host or participant), plus TURN credentials if configured
  turn <userId>                 print TURN credentials (needs TURN_URLS and TURN_SHARED_SECRET)
  events [port] [failFirst]     receive SFU webhook events (default port 4490), optionally answer 503 to the first N`

const [command, roomId, peerId, ttl, role, displayName] = process.argv.slice(2)

if (command === 'events') {
  const webhookSecret = process.env.MAIN_API_WEBHOOK_SECRET
  if (!webhookSecret) {
    console.error('MAIN_API_WEBHOOK_SECRET must be set in .env')
    process.exit(1)
  }
  const listenPort = Number(roomId) || 4490
  let failuresLeft = Number(peerId) || 0
  const seen = new Set<string>()
  createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const timestamp = String(req.headers['x-nops-timestamp'] ?? '')
      const given = Buffer.from(String(req.headers['x-nops-signature'] ?? ''))
      const expected = Buffer.from(`v1=${createHmac('sha256', webhookSecret).update(`${timestamp}.${body}`).digest('hex')}`)
      const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 300
      if (given.length !== expected.length || !timingSafeEqual(given, expected) || !fresh) {
        console.log('REJECTED: bad signature or stale timestamp')
        res.writeHead(401).end()
        return
      }
      if (failuresLeft > 0) {
        failuresLeft--
        console.log('(answering 503 on purpose)')
        res.writeHead(503).end()
        return
      }
      const event = JSON.parse(body) as { id: string; type: string; ts: string; data: unknown }
      const duplicate = seen.has(event.id) ? '  (duplicate, ignored)' : ''
      seen.add(event.id)
      console.log(`${event.ts}  ${event.type.padEnd(12)} ${JSON.stringify(event.data)}${duplicate}`)
      res.writeHead(204).end()
    })
  }).listen(listenPort, '127.0.0.1', () => console.log(`listening for SFU events on http://127.0.0.1:${listenPort}/events`))
  await new Promise(() => {})
}

if (command === 'keygen') {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true })
  await mkdir(keyDir, { recursive: true })
  await writeFile(privateKeyPath, await exportPKCS8(privateKey), { mode: 0o600 })
  await writeFile(publicKeyPath, await exportSPKI(publicKey))
  console.log(`wrote ${privateKeyPath} (keep secret) and ${publicKeyPath}`)
  process.exit(0)
}

if (command === 'token') {
  const userId = peerId
  if (!roomId || !userId) {
    console.error(usage)
    process.exit(1)
  }
  const privateKey = await importPKCS8(await readFile(privateKeyPath, 'utf8'), 'EdDSA').catch(() => {
    console.error(`cannot read ${privateKeyPath} (run: npm run fake-api -- keygen)`)
    process.exit(1)
  })
  const token = await new SignJWT({ room: roomId, role: role || 'participant', ...(displayName ? { name: displayName } : {}) })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setSubject(userId)
    .setIssuer('nops-main-api')
    .setAudience('nops-sfu')
    .setIssuedAt()
    .setExpirationTime(`${Number(ttl) || 60}s`)
    .setJti(randomUUID())
    .sign(privateKey)
  console.log(token)
  const iceServers = iceServersFor(userId)
  const ice = iceServers ? `&ice=${Buffer.from(JSON.stringify(iceServers)).toString('base64url')}` : ''
  console.log(`\n${clientUrl}/?token=${token}${ice}`)
  if (iceServers) console.log(`\nTURN only (forces relay):\n${clientUrl}/?token=${token}${ice}&relay=1`)
  process.exit(0)
}

if (command === 'turn') {
  const iceServers = roomId ? iceServersFor(roomId) : undefined
  if (!iceServers) {
    console.error(roomId ? 'TURN_URLS and TURN_SHARED_SECRET must be set in .env' : usage)
    process.exit(1)
  }
  console.log(JSON.stringify(iceServers, null, 2))
  process.exit(0)
}

if (!secret) {
  console.error('INTERNAL_API_SECRET is not set (run with --env-file=.env)')
  process.exit(1)
}

const routes: Record<string, () => [string, string, unknown?] | undefined> = {
  list: () => ['GET', '/internal/rooms'],
  create: () => {
    if (!roomId) return undefined
    const [maxPeers, minutes] = [peerId, ttl].map((value) => (value ? Number(value) : undefined))
    return ['POST', '/internal/rooms', { roomId, maxPeers, maxDurationMs: minutes && minutes * 60_000 }]
  },
  close: () => (roomId ? ['DELETE', `/internal/rooms/${encodeURIComponent(roomId)}`] : undefined),
  kick: () =>
    roomId && peerId
      ? ['DELETE', `/internal/rooms/${encodeURIComponent(roomId)}/peers/${encodeURIComponent(peerId)}`]
      : undefined,
}

const route = command ? routes[command]?.() : undefined
if (!route) {
  console.error(usage)
  process.exit(1)
}

const [method, path, body] = route
const url = `http://${host}:${port}${path}`
const response = await fetch(url, {
  method,
  headers: {
    authorization: `Bearer ${secret}`,
    ...(body ? { 'content-type': 'application/json' } : {}),
  },
  body: body ? JSON.stringify(body) : undefined,
}).catch(() => {
  console.error(`cannot reach the media server at ${url} (is npm run dev running?)`)
  process.exit(1)
})

const text = await response.text()
console.log(`${method} ${path} -> ${response.status}${text ? `\n${text}` : ''}`)
process.exitCode = response.ok ? 0 : 1
