import { loadJoinTokenKey } from './auth/join-token.js'
import { startInternalServer } from './internal/server.js'
import { setWorkers } from './media/rooms.js'
import { closeWorkers, createWorkers } from './media/workers.js'
import { closeSignalingServer, startSignalingServer } from './signaling/server.js'

await loadJoinTokenKey()

console.info(`n-ops-media-server starting (node ${process.version})`)

const workers = await createWorkers()

if (workers.length == 0) {
  throw new Error('No mediasoup worker started')
}
setWorkers(workers)

await startSignalingServer()
const internalServer = await startInternalServer()

let shuttingDown = false
const shutdown = async () => {
  if (shuttingDown) return
  shuttingDown = true
  console.info('Shutting down server...')
  await closeSignalingServer()
  await internalServer.close()
  closeWorkers(workers)
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
