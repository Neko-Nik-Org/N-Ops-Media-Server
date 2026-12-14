import { mediaCodecs } from './media/codecs.js'
import { closeWorkers, createWorkers } from './media/workers.js'
import { closeSignalingServer, startSignalingServer } from './signaling/server.js'

console.info(`n-ops-media-server starting (node ${process.version})`)

const workers = await createWorkers()

const worker = workers[0]
if (!worker) {
  throw new Error('No mediasoup worker started')
}

const router = await worker.createRouter({ mediaCodecs })
console.info(`worker pid:${worker.pid} router id:${router.id}`)

await startSignalingServer(router)

let shuttingDown = false
const shutdown = async () => {
  if (shuttingDown) return
  shuttingDown = true
  console.info('Shutting down server...')
  await closeSignalingServer()
  closeWorkers(workers)
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
