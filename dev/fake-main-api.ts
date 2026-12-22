const host = process.env.INTERNAL_HOST || '127.0.0.1'
const port = process.env.INTERNAL_PORT || '4480'
const secret = process.env.INTERNAL_API_SECRET

if (!secret) {
  console.error('INTERNAL_API_SECRET is not set (run with --env-file=.env)')
  process.exit(1)
}

const usage = `usage: npm run fake-api -- <command>
  list                     list rooms and peers
  create <roomId>          create a room
  close <roomId>           close a room, everyone is removed
  kick <roomId> <peerId>   remove one peer`

const [command, roomId, peerId] = process.argv.slice(2)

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
