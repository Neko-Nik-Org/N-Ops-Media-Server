import type { types } from 'mediasoup'
import { WebSocket, WebSocketServer } from 'ws'
import { config } from '../config/index.js'
import { ClientError, type ErrorCode } from './errors.js'
import { clientRequestSchema, type ClientRequest, type ServerNotification } from './schemas.js'
import type { Room } from '../media/room.js'
import { verifyJoinToken } from '../auth/join-token.js'
import { Peer } from '../media/peer.js'
import { getRoom } from '../media/rooms.js'

let wss: WebSocketServer | null = null
const connections = new Map<Peer, Connection>()
type Connection = {
  socket: WebSocket
  room: Room | null
  peer: Peer | null
  queue: Promise<void>
  pending: number
  tokens: number
  lastRefill: number
}
const watchedRooms = new WeakSet<Room>()
const MAX_PENDING_REQUESTS = 100

function takeMessageToken(conn: Connection) {
  const now = Date.now()
  const { messagesPerSecond, messageBurst } = config.limits
  conn.tokens = Math.min(messageBurst, conn.tokens + ((now - conn.lastRefill) / 1000) * messagesPerSecond)
  conn.lastRefill = now
  if (conn.tokens < 1) return false
  conn.tokens -= 1
  return true
}

type ServerMessage =
  { id: number | null; ok: true; data: unknown } | { id: number | null; ok: false; error: ErrorCode } | ServerNotification

const send = (socket: WebSocket, data: ServerMessage) => {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(data))
  }
}

export async function startSignalingServer(): Promise<void> {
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
    const conn: Connection = {
      socket,
      room: null,
      peer: null,
      queue: Promise.resolve(),
      pending: 0,
      tokens: config.limits.messageBurst,
      lastRefill: Date.now(),
    }
    const joinTimer = setTimeout(() => {
      if (!conn.peer) socket.close(4002, 'Join timeout')
    }, config.limits.joinTimeoutMs)

    socket.on('message', (data) => {
      if (!takeMessageToken(conn) || conn.pending >= MAX_PENDING_REQUESTS) {
        socket.close(4003, 'Rate limit')
        return
      }

      let message: unknown
      try {
        message = JSON.parse(data.toString())
      } catch {
        send(socket, { id: null, ok: false, error: 'invalid_json' })
        return
      }

      const requestId =
        typeof message === 'object' &&
        message !== null &&
        'id' in message &&
        typeof message.id === 'number' &&
        Number.isInteger(message.id) &&
        message.id > 0
          ? message.id
          : null

      const result = clientRequestSchema.safeParse(message)
      if (!result.success) {
        send(socket, { id: requestId, ok: false, error: 'invalid_request' })
        return
      }

      const req: ClientRequest = result.data
      conn.pending++
      conn.queue = conn.queue.then(() =>
        handleRequest(conn, req)
          .catch((err: unknown) => {
            if (err instanceof ClientError) {
              console.warn(`${req.method} refused: ${err.code}${err.message === err.code ? '' : ` (${err.message})`}`)
              send(socket, { id: req.id, ok: false, error: err.code })
              return
            }
            console.error(`${req.method} failed:`, err)
            send(socket, { id: req.id, ok: false, error: 'internal_error' })
          })
          .finally(() => conn.pending--),
      )
    })
    socket.on('close', () => {
      clearTimeout(joinTimer)
      const { room, peer } = conn
      if (!room || !peer) return
      connections.delete(peer)
      peer.close()
      room.removePeer(peer)
      notifyOthers(room, peer, { method: 'peerLeft', data: { peerId: peer.id } })
    })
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

async function handleRequest(conn: Connection, req: ClientRequest) {
  if (req.method === 'join') return join(conn, req)

  const { socket, room, peer } = conn
  if (!room || !peer) throw new ClientError('not_joined')

  switch (req.method) {
    case 'createWebRtcTransport': {
      const exists = [...peer.transports.values()].some((t) => t.appData.direction === req.data.direction)
      if (exists) throw new ClientError('not_allowed', `already have a ${req.data.direction} transport`)
      const transport = await room.router.createWebRtcTransport({
        listenInfos: [
          {
            protocol: 'udp',
            ip: config.rtc.listenIp,
            announcedAddress: config.rtc.announcedAddress,
            portRange: { min: config.rtc.minPort, max: config.rtc.maxPort },
          },
          {
            protocol: 'tcp',
            ip: config.rtc.listenIp,
            announcedAddress: config.rtc.announcedAddress,
            portRange: { min: config.rtc.minPort, max: config.rtc.maxPort },
          },
        ],
        preferUdp: true,
        appData: { direction: req.data.direction },
      })

      peer.transports.set(transport.id, transport)
      send(socket, {
        id: req.id,
        ok: true,
        data: {
          id: transport.id,
          iceParameters: transport.iceParameters,
          iceCandidates: transport.iceCandidates,
          dtlsParameters: transport.dtlsParameters,
        },
      })
      break
    }

    case 'connectWebRtcTransport': {
      const transport = peer.transports.get(req.data.transportId)
      if (!transport) throw new ClientError('not_found', 'transport')

      await transport.connect({ dtlsParameters: req.data.dtlsParameters })

      send(socket, { id: req.id, ok: true, data: {} })

      break
    }
    case 'restartIce': {
      const transport = peer.transports.get(req.data.transportId)
      if (!transport) throw new ClientError('not_found', 'transport')

      const iceParameters = await transport.restartIce()

      send(socket, { id: req.id, ok: true, data: { iceParameters } })

      break
    }

    case 'produce': {
      const transport = peer.transports.get(req.data.transportId)
      if (!transport) throw new ClientError('not_found', 'transport')
      if (transport.appData.direction !== 'send') throw new ClientError('not_allowed', 'not a send transport')
      if (peer.producers.size > 0) throw new ClientError('not_allowed', 'already producing')

      const producer = await transport.produce({
        kind: req.data.kind,
        rtpParameters: req.data.rtpParameters as types.RtpParameters,
        appData: { peerId: peer.id },
      })
      peer.producers.set(producer.id, producer)
      await room.speakerObserver.addProducer({ producerId: producer.id })
      notifyOthers(room, peer, { method: 'newProducer', data: { peerId: peer.id, producerId: producer.id } })
      producer.on('transportclose', () => peer.producers.delete(producer.id))
      console.info(`producer created id:${producer.id} kind:${producer.kind}`)
      send(socket, { id: req.id, ok: true, data: { id: producer.id } })
      break
    }

    case 'consume': {
      const transport = peer.transports.get(req.data.transportId)
      if (!transport) throw new ClientError('not_found', 'transport')

      if (transport.appData.direction !== 'recv') throw new ClientError('not_allowed', 'not a recv transport')
      if (peer.producers.has(req.data.producerId)) throw new ClientError('not_allowed', 'cannot consume own producer')
      const already = [...peer.consumers.values()].some((c) => c.producerId === req.data.producerId)
      if (already) throw new ClientError('not_allowed', 'already consuming this producer')

      const rtpCapabilities = req.data.rtpCapabilities as types.RtpCapabilities

      if (!room.router.canConsume({ producerId: req.data.producerId, rtpCapabilities })) {
        throw new ClientError('cannot_consume')
      }

      const consumer = await transport.consume({ producerId: req.data.producerId, rtpCapabilities, paused: true })
      peer.consumers.set(consumer.id, consumer)

      consumer.on('transportclose', () => peer.consumers.delete(consumer.id))
      consumer.on('producerclose', () => {
        peer.consumers.delete(consumer.id)
        send(socket, { method: 'consumerClosed', data: { consumerId: consumer.id } })
      })
      send(socket, {
        id: req.id,
        ok: true,
        data: { id: consumer.id, producerId: consumer.producerId, kind: consumer.kind, rtpParameters: consumer.rtpParameters },
      })

      break
    }

    case 'resumeConsumer': {
      const consumer = peer.consumers.get(req.data.consumerId)
      if (!consumer) throw new ClientError('not_found', 'consumer')
      await consumer.resume()
      send(socket, { id: req.id, ok: true, data: {} })
      break
    }

    case 'setMuted': {
      const producer = [...peer.producers.values()][0]
      if (!producer) {
        throw new ClientError('not_found', 'producer')
      }
      if (req.data.muted) {
        await producer.pause()
      } else {
        await producer.resume()
      }
      notifyOthers(room, peer, { method: 'peerMuted', data: { peerId: peer.id, muted: req.data.muted } })
      send(socket, { id: req.id, ok: true, data: {} })
      break
    }

    default: {
      const unhandled: never = req
      throw new Error(`Unhandled method: ${JSON.stringify(unhandled)}`)
    }
  }
}

async function join(conn: Connection, req: Extract<ClientRequest, { method: 'join' }>) {
  if (conn.peer) throw new ClientError('already_joined')
  const { sub: userId, room: roomId } = await verifyJoinToken(req.data.token).catch((err: unknown) => {
    throw new ClientError('unauthorized', tokenErrorReason(err))
  })

  if (conn.socket.readyState !== WebSocket.OPEN) return
  const room = getRoom(roomId)
  if (!room) throw new ClientError('room_not_found')
  if (room.peers.has(userId)) throw new ClientError('duplicate_user')
  if (room.peers.size >= config.limits.maxPeersPerRoom) throw new ClientError('room_full')

  const peer = new Peer(userId)
  room.addPeer(peer)
  watchRoom(room)
  conn.room = room
  conn.peer = peer
  connections.set(peer, conn)
  peer.once('close', () => conn.socket.close(4001, 'Removed'))

  send(conn.socket, {
    id: req.id,
    ok: true,
    data: {
      peerId: peer.id,
      roomId: room.id,
      routerRtpCapabilities: room.router.rtpCapabilities,
      activeSpeakerId: room.activeSpeakerId,
      peers: [...room.peers.values()]
        .filter((other) => other !== peer)
        .map((other) => ({
          id: other.id,
          producerIds: [...other.producers.keys()],
          muted: [...other.producers.values()].some((p) => p.paused),
        })),
    },
  })

  notifyOthers(room, peer, { method: 'peerJoined', data: { peerId: peer.id } })
}

function notifyOthers(room: Room, except: Peer, notification: ServerNotification) {
  for (const other of room.peers.values()) {
    if (other === except) continue
    const otherConn = connections.get(other)
    if (otherConn) send(otherConn.socket, notification)
  }
}

function tokenErrorReason(err: unknown) {
  if (!(err instanceof Error)) return 'unknown'
  if ('code' in err && typeof err.code === 'string') return err.code
  return err.message.slice(0, 80)
}

function watchRoom(room: Room) {
  if (watchedRooms.has(room)) return
  watchedRooms.add(room)
  room.on('activeSpeaker', (peerId) => {
    for (const p of room.peers.values()) {
      const c = connections.get(p)
      if (c) send(c.socket, { method: 'activeSpeaker', data: { peerId } })
    }
  })
}
