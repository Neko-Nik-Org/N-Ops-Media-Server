import { loadJoinTokenKey } from './auth/join-token.js'
import { startInternalServer } from './internal/server.js'
import { startIdleRoomSweeper } from './media/rooms.js'
import { closeWorkers, createWorkers } from './media/workers.js'
import { config } from './config/index.js'
import { closeSignalingServer, startSignalingServer } from './signaling/server.js'

await loadJoinTokenKey()

console.info(`n-ops-media-server starting (node ${process.version})`)

const workerCount = await createWorkers()
if (workerCount === 0) throw new Error('No mediasoup worker started')
const stopIdleRoomSweeper = startIdleRoomSweeper(config.limits.roomIdleTimeoutMs)

await startSignalingServer()
const internalServer = await startInternalServer()

let shuttingDown = false
const shutdown = async () => {
  if (shuttingDown) return
  shuttingDown = true
  console.info('Shutting down server...')
  stopIdleRoomSweeper()
  await closeSignalingServer()
  await internalServer.close()
  closeWorkers()
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
