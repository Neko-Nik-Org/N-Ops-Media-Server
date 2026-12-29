import { randomUUID } from 'node:crypto'
import type { types } from 'mediasoup'
import { WebSocket, WebSocketServer } from 'ws'
import { config } from '../config/index.js'
import { emitEvent } from '../events/main-api.js'
import { ClientError, type ErrorCode } from './errors.js'
import { RateLimiter } from './rate-limiter.js'
import { clientRequestSchema, type ClientRequest, type PeerInfo, type ProducerInfo, type ServerNotification } from './schemas.js'
import { sourceKinds } from '../media/codecs.js'
import type { Room } from '../media/room.js'
import { verifyJoinToken } from '../auth/join-token.js'
import { Peer, type ProducerData } from '../media/peer.js'
import { getRoom, removeRoom } from '../media/rooms.js'

let wss: WebSocketServer | null = null
let heartbeat: NodeJS.Timeout | null = null
const connections = new Map<Peer, Connection>()
const sockets = new WeakMap<WebSocket, Connection>()
type Connection = {
  socket: WebSocket
  room: Room | null
  peer: Peer | null
  queue: Promise<void>
  pending: number
  alive: boolean
  messages: RateLimiter
  chat: RateLimiter
}
const watchedRooms = new WeakSet<Room>()
const MAX_PENDING_REQUESTS = 100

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

  heartbeat = setInterval(() => {
    for (const socket of server.clients) {
      const conn = sockets.get(socket)
      if (!conn) continue
      if (!conn.alive) {
        socket.terminate()
        continue
      }
      conn.alive = false
      socket.ping()
    }
  }, config.limits.heartbeatIntervalMs)
  heartbeat.unref()

  server.on('connection', (socket) => {
    const conn: Connection = {
      socket,
      room: null,
      peer: null,
      queue: Promise.resolve(),
      pending: 0,
      alive: true,
      messages: new RateLimiter(config.limits.messagesPerSecond, config.limits.messageBurst),
      chat: new RateLimiter(config.limits.chatMessagesPerSecond, config.limits.chatBurst),
    }
    sockets.set(socket, conn)
    socket.on('pong', () => {
      conn.alive = true
    })
    const joinTimer = setTimeout(() => {
      if (!conn.peer) socket.close(4002, 'Join timeout')
    }, config.limits.joinTimeoutMs)

    socket.on('message', (data) => {
      conn.alive = true
      if (!conn.messages.take() || conn.pending >= MAX_PENDING_REQUESTS) {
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
      conn.peer?.close('left')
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
  if (heartbeat) clearInterval(heartbeat)
  heartbeat = null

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
        webRtcServer: room.webRtcServer,
        preferUdp: true,
        initialAvailableOutgoingBitrate: config.limits.initialOutgoingBitrate,
        appData: { direction: req.data.direction },
      })
      if (req.data.direction === 'send') await transport.setMaxIncomingBitrate(config.limits.maxIncomingBitrate)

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
      const { kind, source } = req.data
      if (sourceKinds[source] !== kind) throw new ClientError('invalid_request', `${source} must be ${sourceKinds[source]}`)
      if ([...peer.producers.values()].some((p) => p.appData.source === source)) {
        throw new ClientError('not_allowed', `already producing ${source}`)
      }

      const producer = await transport.produce<ProducerData>({
        kind,
        rtpParameters: req.data.rtpParameters as types.RtpParameters,
        appData: { peerId: peer.id, source },
      })
      peer.producers.set(producer.id, producer)
      producer.on('transportclose', () => peer.producers.delete(producer.id))
      if (source === 'mic') await room.speakerObserver.addProducer({ producerId: producer.id })
      send(socket, { id: req.id, ok: true, data: { id: producer.id } })
      notifyOthers(room, peer, { method: 'newProducer', data: { peerId: peer.id, ...producerInfo(producer) } })
      break
    }

    case 'consume': {
      const transport = peer.transports.get(req.data.transportId)
      if (!transport) throw new ClientError('not_found', 'transport')

      if (transport.appData.direction !== 'recv') throw new ClientError('not_allowed', 'not a recv transport')
      if (peer.producers.has(req.data.producerId)) throw new ClientError('not_allowed', 'cannot consume own producer')
      const already = [...peer.consumers.values()].some((c) => c.producerId === req.data.producerId)
      if (already) throw new ClientError('not_allowed', 'already consuming this producer')

      const producer = [...room.peers.values()].map((p) => p.producers.get(req.data.producerId)).find(Boolean)
      if (!producer) throw new ClientError('not_found', 'producer')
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
        data: {
          id: consumer.id,
          producerId: consumer.producerId,
          kind: consumer.kind,
          rtpParameters: consumer.rtpParameters,
          source: producer.appData.source,
          producerPaused: consumer.producerPaused,
        },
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

    case 'kickPeer': {
      requireHost(peer)
      const target = room.peers.get(req.data.peerId)
      if (!target) throw new ClientError('not_found', 'peer')
      if (target === peer) throw new ClientError('not_allowed', 'cannot kick yourself')
      console.info(`host ${peer.id} kicked ${target.id} from ${room.id}`)
      target.close('kicked')
      send(socket, { id: req.id, ok: true, data: {} })
      break
    }

    case 'mutePeer': {
      requireHost(peer)
      const target = room.peers.get(req.data.peerId)
      if (!target) throw new ClientError('not_found', 'peer')
      const producer = [...target.producers.values()].find((p) => p.appData.source === req.data.source)
      if (!producer) throw new ClientError('not_found', 'producer')
      if (!producer.paused) {
        await producer.pause()
        const { source } = producer.appData
        notifyOthers(room, target, {
          method: 'producerPaused',
          data: { peerId: target.id, producerId: producer.id, source, paused: true },
        })
        const targetConn = connections.get(target)
        if (targetConn) send(targetConn.socket, { method: 'mutedByHost', data: { producerId: producer.id, source, by: peer.id } })
      }
      send(socket, { id: req.id, ok: true, data: {} })
      break
    }

    case 'endMeeting': {
      requireHost(peer)
      console.info(`host ${peer.id} ended ${room.id}`)
      send(socket, { id: req.id, ok: true, data: {} })
      removeRoom(room, 'host')
      break
    }

    case 'chatMessage': {
      if (!conn.chat.take()) throw new ClientError('rate_limited', 'chat')
      const message = { id: randomUUID(), peerId: peer.id, text: req.data.text, ts: new Date().toISOString() }
      send(socket, { id: req.id, ok: true, data: { id: message.id, ts: message.ts } })
      notifyOthers(room, peer, { method: 'chatMessage', data: message })
      break
    }

    case 'pauseProducer':
    case 'resumeProducer': {
      const producer = peer.producers.get(req.data.producerId)
      if (!producer) throw new ClientError('not_found', 'producer')
      const paused = req.method === 'pauseProducer'
      if (producer.paused !== paused) {
        if (paused) await producer.pause()
        else await producer.resume()
        notifyOthers(room, peer, {
          method: 'producerPaused',
          data: { peerId: peer.id, producerId: producer.id, source: producer.appData.source, paused },
        })
      }
      send(socket, { id: req.id, ok: true, data: {} })
      break
    }

    case 'closeProducer': {
      const producer = peer.producers.get(req.data.producerId)
      if (!producer) throw new ClientError('not_found', 'producer')
      producer.close()
      peer.producers.delete(producer.id)
      send(socket, { id: req.id, ok: true, data: {} })
      break
    }

    case 'pauseConsumer': {
      const consumer = peer.consumers.get(req.data.consumerId)
      if (!consumer) throw new ClientError('not_found', 'consumer')
      await consumer.pause()
      send(socket, { id: req.id, ok: true, data: {} })
      break
    }

    case 'setConsumerPreferredLayers': {
      const consumer = peer.consumers.get(req.data.consumerId)
      if (!consumer) throw new ClientError('not_found', 'consumer')
      if (consumer.kind !== 'video') throw new ClientError('not_allowed', 'not a video consumer')
      const { spatialLayer, temporalLayer } = req.data
      await consumer.setPreferredLayers(temporalLayer === undefined ? { spatialLayer } : { spatialLayer, temporalLayer })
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
  const {
    sub: userId,
    room: roomId,
    role,
    name,
  } = await verifyJoinToken(req.data.token).catch((err: unknown) => {
    throw new ClientError('unauthorized', tokenErrorReason(err))
  })

  if (conn.socket.readyState !== WebSocket.OPEN) return
  const room = getRoom(roomId)
  if (!room) throw new ClientError('room_not_found')
  const previous = room.peers.get(userId)
  if (!previous && room.peers.size >= room.maxPeers) throw new ClientError('room_full')
  previous?.close('replaced')

  const peer = new Peer(userId, role, name ?? userId)
  room.addPeer(peer)
  watchRoom(room)
  conn.room = room
  conn.peer = peer
  connections.set(peer, conn)
  peer.once('close', (reason) => {
    connections.delete(peer)
    room.removePeer(peer)
    notifyOthers(room, peer, { method: 'peerLeft', data: { peerId: peer.id } })
    emitEvent({ type: 'peer.left', data: { roomId: room.id, userId: peer.id } })
    if (reason === 'kicked') conn.socket.close(4001, 'Removed')
    if (reason === 'replaced') conn.socket.close(4007, 'Joined from another session')
    if (reason === 'room_closed') conn.socket.close(4005, 'Meeting ended')
    if (reason === 'server_error') conn.socket.close(4006, 'Server error, rejoin')
    if (reason === 'shutdown') conn.socket.close(1001, 'server shutting down')
  })

  send(conn.socket, {
    id: req.id,
    ok: true,
    data: {
      peerId: peer.id,
      name: peer.name,
      role: peer.role,
      roomId: room.id,
      routerRtpCapabilities: room.router.rtpCapabilities,
      activeSpeakerId: room.activeSpeakerId,
      endsAt: room.endsAt,
      peers: [...room.peers.values()]
        .filter((other) => other !== peer)
        .map((other) => ({
          id: other.id,
          name: other.name,
          role: other.role,
          producers: [...other.producers.values()].map(producerInfo),
        })),
    },
  })

  notifyOthers(room, peer, { method: 'peerJoined', data: peerInfo(peer) })
  emitEvent({ type: 'peer.joined', data: { roomId: room.id, userId: peer.id } })
}

function peerInfo(peer: Peer): PeerInfo {
  return { peerId: peer.id, name: peer.name, role: peer.role }
}

function requireHost(peer: Peer) {
  if (peer.role !== 'host') throw new ClientError('not_allowed', 'host only')
}

function producerInfo(producer: types.Producer<ProducerData>): ProducerInfo {
  return { producerId: producer.id, kind: producer.kind, source: producer.appData.source, paused: producer.paused }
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
