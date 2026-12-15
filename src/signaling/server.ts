import type { types } from 'mediasoup'
import { WebSocket, WebSocketServer } from 'ws'
import { config } from '../config/index.js'
import { clientRequestSchema, type ClientRequest, type ServerNotification } from './schemas.js'

let wss: WebSocketServer | null = null

type Peer = {
  transports: Map<string, types.WebRtcTransport>
  producers: Map<string, types.Producer>
  consumers: Map<string, types.Consumer>
}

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
    const peer: Peer = { transports: new Map(), producers: new Map(), consumers: new Map() }

    socket.on('message', (data) => {
      let message: unknown
      try {
        message = JSON.parse(data.toString())
      } catch {
        send(socket, { id: null, ok: false, error: 'Invalid JSON' })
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
        send(socket, { id: requestId, ok: false, error: 'Invalid request' })
        return
      }

      const req: ClientRequest = result.data
      handleRequest(socket, peer, router, req).catch((err) => {
        console.error('Request failed:', err)
        send(socket, { id: req.id, ok: false, error: 'Request failed' })
      })
    })
    socket.on('close', () => {
      for (const transport of peer.transports.values()) transport.close()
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

async function handleRequest(socket: WebSocket, peer: Peer, router: types.Router, req: ClientRequest) {
  switch (req.method) {
    case 'getRouterRtpCapabilities': {
      send(socket, { id: req.id, ok: true, data: router.rtpCapabilities })
      break
    }
    case 'createWebRtcTransport': {
      const transport = await router.createWebRtcTransport({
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
      if (!transport) throw new Error('Transport not found')

      await transport.connect({ dtlsParameters: req.data.dtlsParameters })

      send(socket, { id: req.id, ok: true, data: {} })

      break
    }

    case 'produce': {
      const transport = peer.transports.get(req.data.transportId)
      if (!transport) throw new Error('Transport not found')

      const producer = await transport.produce({
        kind: req.data.kind,
        rtpParameters: req.data.rtpParameters as types.RtpParameters,
      })
      peer.producers.set(producer.id, producer)
      producer.on('transportclose', () => peer.producers.delete(producer.id))
      console.info(`producer created id:${producer.id} kind:${producer.kind}`)
      send(socket, { id: req.id, ok: true, data: { id: producer.id } })
      break
    }

    case 'consume': {
      const transport = peer.transports.get(req.data.transportId)
      if (!transport) throw new Error('Transport not found')

      const rtpCapabilities = req.data.rtpCapabilities as types.RtpCapabilities

      if (!router.canConsume({ producerId: req.data.producerId, rtpCapabilities })) {
        throw new Error('Can not consume')
      }

      const consumer = await transport.consume({ producerId: req.data.producerId, rtpCapabilities, paused: true })
      peer.consumers.set(consumer.id, consumer)

      consumer.on('transportclose', () => peer.consumers.delete(consumer.id))
      consumer.on('producerclose', () => peer.consumers.delete(consumer.id))
      send(socket, {
        id: req.id,
        ok: true,
        data: { id: consumer.id, producerId: consumer.producerId, kind: consumer.kind, rtpParameters: consumer.rtpParameters },
      })

      break
    }

    case 'resumeConsumer': {
      const consumer = peer.consumers.get(req.data.consumerId)
      if (!consumer) throw new Error('Consumer not found')
      await consumer.resume()
      send(socket, { id: req.id, ok: true, data: {} })
      break
    }

    default: {
      const unhandled: never = req
      throw new Error(`Unhandled method: ${JSON.stringify(unhandled)}`)
    }
  }
}
