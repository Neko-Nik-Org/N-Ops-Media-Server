import { loadJoinTokenKey } from './auth/join-token.js'
import { startInternalServer } from './internal/server.js'
import { closeAllRooms, roomEvents, startIdleRoomSweeper } from './media/rooms.js'
import { emitEvent, flushEvents } from './events/main-api.js'
import { closeWorkers, createWorkers } from './media/workers.js'
import { config } from './config/index.js'
import { closeSignalingServer, startSignalingServer } from './signaling/server.js'

await loadJoinTokenKey()

console.info(`n-ops-media-server starting (node ${process.version})`)

const workerCount = await createWorkers()
if (workerCount === 0) throw new Error('No mediasoup worker started')
roomEvents.on('closed', (room, reason) => emitEvent({ type: 'room.closed', data: { roomId: room.id, reason } }))
if (!config.events.webhookUrl) console.warn('MAIN_API_WEBHOOK_URL not set: events to the Main API are disabled')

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
  closeAllRooms('shutdown')
  await flushEvents(3000)
  closeWorkers()
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
