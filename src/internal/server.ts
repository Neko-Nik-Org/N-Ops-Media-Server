import { timingSafeEqual } from 'node:crypto'
import Fastify from 'fastify'
import { config } from '../config/index.js'
import { getOrCreateRoom, getRoom, listRooms, removeRoom } from '../media/rooms.js'
import { createRoomSchema, peerParamsSchema, roomParamsSchema } from './schemas.js'

export async function startInternalServer() {
  const expected = Buffer.from(config.internal.secret)
  const app = Fastify({ bodyLimit: 16 * 1024 })

  app.get('/health', async () => ({ ok: true }))

  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/internal/')) return

    const auth = request.headers.authorization
    const provided = Buffer.from(auth?.startsWith('Bearer ') ? auth.slice(7) : '')
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return reply.code(401).send({ error: 'Unauthorized' })
    }
  })

  app.get('/internal/rooms', async () => ({
    rooms: listRooms().map((room) => ({ id: room.id, peers: [...room.peers.keys()] })),
  }))

  app.post('/internal/rooms', async (request, reply) => {
    const parsed = createRoomSchema.safeParse(request.body)
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid body' })

    const room = await getOrCreateRoom(parsed.data.roomId)
    return { id: room.id }
  })

  app.delete('/internal/rooms/:roomId', async (request, reply) => {
    const parsed = roomParamsSchema.safeParse(request.params)
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid params' })

    const room = getRoom(parsed.data.roomId)
    if (!room) return reply.code(404).send({ error: 'Room not found' })

    removeRoom(room, 'api')
    return reply.code(204).send()
  })

  app.delete('/internal/rooms/:roomId/peers/:peerId', async (request, reply) => {
    const parsed = peerParamsSchema.safeParse(request.params)
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid params' })

    const peer = getRoom(parsed.data.roomId)?.peers.get(parsed.data.peerId)
    if (!peer) return reply.code(404).send({ error: 'Peer not found' })

    peer.close('kicked')
    return reply.code(204).send()
  })

  await app.listen({ host: config.internal.host, port: config.internal.port })
  console.info(`Internal API listening on http://${config.internal.host}:${config.internal.port}`)
  return app
}
