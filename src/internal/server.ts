import { timingSafeEqual } from 'node:crypto'
import Fastify from 'fastify'
import { config } from '../config/index.js'
import { listRooms } from '../media/rooms.js'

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

  await app.listen({ host: config.internal.host, port: config.internal.port })
  console.info(`Internal API listening on http://${config.internal.host}:${config.internal.port}`)
  return app
}
