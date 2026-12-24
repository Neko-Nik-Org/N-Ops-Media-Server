import * as mediasoup from 'mediasoup'
import type { types } from 'mediasoup'
import { config } from '../config/index.js'

export type WorkerData = { webRtcServer: types.WebRtcServer }

const workers: types.Worker<WorkerData>[] = []
let nextWorker = 0
let stopping = false

async function startWorker(slot: number) {
  const worker = await mediasoup.createWorker<WorkerData>({ logLevel: config.mediasoup.logLevel })
  const listen = { ip: config.rtc.listenIp, announcedAddress: config.rtc.announcedAddress, port: config.rtc.port + slot }
  try {
    worker.appData.webRtcServer = await worker.createWebRtcServer({
      listenInfos: [
        { protocol: 'udp', ...listen },
        { protocol: 'tcp', ...listen },
      ],
    })
  } catch (err) {
    worker.close()
    throw err
  }

  worker.on('died', (error) => {
    console.error(`mediasoup worker died slot:${slot} pid:${worker.pid}`, error)
    if (!stopping) replaceWorker(slot)
  })

  workers[slot] = worker
  return worker
}

function replaceWorker(slot: number) {
  startWorker(slot)
    .then((worker) => console.info(`replacement worker started slot:${slot} pid:${worker.pid}`))
    .catch((err: unknown) => {
      console.error(`replacing worker slot:${slot} failed, retrying in 5s`, err)
      setTimeout(() => {
        if (!stopping) replaceWorker(slot)
      }, 5000).unref()
    })
}

export async function createWorkers() {
  for (let slot = 0; slot < config.mediasoup.numWorkers; slot++) await startWorker(slot)
  return workers.length
}

export function pickWorker(): types.Worker<WorkerData> {
  for (let tries = 0; tries < workers.length; tries++) {
    const worker = workers[nextWorker++ % workers.length]
    if (worker && !worker.closed) return worker
  }
  throw new Error('No live mediasoup worker')
}

export function closeWorkers() {
  stopping = true
  for (const worker of workers) worker.close()
}
