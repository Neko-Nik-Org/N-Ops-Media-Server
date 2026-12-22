import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { SignJWT, exportPKCS8, exportSPKI, generateKeyPair, importPKCS8 } from 'jose'

const host = process.env.INTERNAL_HOST || '127.0.0.1'
const port = process.env.INTERNAL_PORT || '4480'
const secret = process.env.INTERNAL_API_SECRET
const keyDir = 'dev/keys'
const privateKeyPath = `${keyDir}/join-token.private.pem`
const publicKeyPath = `${keyDir}/join-token.public.pem`
const clientUrl = process.env.TEST_CLIENT_URL || 'http://localhost:5173'

const usage = `usage: npm run fake-api -- <command>
  list                          list rooms and peers
  create <roomId>               create a room
  close <roomId>                close a room, everyone is removed
  kick <roomId> <peerId>        remove one peer
  keygen                        create the dev Ed25519 key pair in ${keyDir}/
  token <roomId> <userId> [ttl] sign a join token (ttl in seconds, default 60)`

const [command, roomId, peerId, ttl] = process.argv.slice(2)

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
  const token = await new SignJWT({ room: roomId })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setSubject(userId)
    .setIssuer('nops-main-api')
    .setAudience('nops-sfu')
    .setIssuedAt()
    .setExpirationTime(`${Number(ttl) || 60}s`)
    .setJti(randomUUID())
    .sign(privateKey)
  console.log(token)
  console.log(`\n${clientUrl}/?token=${token}`)
  process.exit(0)
}

if (!secret) {
  console.error('INTERNAL_API_SECRET is not set (run with --env-file=.env)')
  process.exit(1)
}

const routes: Record<string, () => [string, string, unknown?] | undefined> = {
  list: () => ['GET', '/internal/rooms'],
  create: () => (roomId ? ['POST', '/internal/rooms', { roomId }] : undefined),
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
