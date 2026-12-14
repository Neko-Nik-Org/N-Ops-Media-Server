import type { types } from 'mediasoup'
import { WebSocket, WebSocketServer } from 'ws'
import { config } from '../config/index.js'
import { clientRequestSchema, type ServerNotification } from './schemas.js'

let wss: WebSocketServer | null = null

type ServerMessage =
  { id: number | null; ok: true; data: unknown } | { id: number | null; ok: false; error: string } | ServerNotification

const send = (socket: WebSocket, data: ServerMessage) => {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(data))
  }
}

export async function startSignalingServer(router: types.Router): Promise<void> {
  if (wss) {
    throw new Error('Signaling server is already running')
  }

  const server = new WebSocketServer({
    host: config.signaling.host,
    port: config.signaling.port,
    maxPayload: 64 * 1024,
  })

  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })
  wss = server

  server.on('connection', (socket) => {
    socket.on('message', (data) => {
      let message: unknown
      try {
        message = JSON.parse(data.toString())
      } catch {
        send(socket, { id: null, ok: false, error: 'Invalid JSON' })
        return
      }

      const result = clientRequestSchema.safeParse(message)
      if (!result.success) {
        send(socket, { id: null, ok: false, error: 'Invalid request' })
        return
      }

      const req = result.data
      switch (req.method) {
        case 'getRouterRtpCapabilities': {
          send(socket, { id: req.id, ok: true, data: router.rtpCapabilities })
          break
        }
        default: {
          const unhandled: never = req.method
          throw new Error(`Unhandled method: ${String(unhandled)}`)
        }
      }
    })
    socket.on('close', () => {})
    socket.on('error', (err) => {
      console.error('Signaling socket error:', err.message)
    })
  })

  console.info(`Signaling server listening on ws://${config.signaling.host}:${config.signaling.port}`)
}

export async function closeSignalingServer(): Promise<void> {
  if (!wss) return
  const server = wss
  wss = null

  for (const client of server.clients) {
    client.close(1001, 'server shutting down')
  }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  console.info('Signaling server closed')
}
