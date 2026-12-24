import * as mediasoup from 'mediasoup'
import type { types } from 'mediasoup'
import { config } from '../config/index.js'

export type WorkerData = { webRtcServer: types.WebRtcServer }

export async function createWorkers(): Promise<types.Worker<WorkerData>[]> {
  const workers: types.Worker<WorkerData>[] = []

  for (let i = 0; i < config.mediasoup.numWorkers; i++) {
    const worker = await mediasoup.createWorker<WorkerData>({ logLevel: config.mediasoup.logLevel })

    const listen = { ip: config.rtc.listenIp, announcedAddress: config.rtc.announcedAddress, port: config.rtc.port + i }
    worker.appData.webRtcServer = await worker.createWebRtcServer({
      listenInfos: [
        { protocol: 'udp', ...listen },
        { protocol: 'tcp', ...listen },
      ],
    })

    worker.on('died', (error) => {
      console.error(`Mediasoup worker died - pid:${worker.pid} `, error)
      process.exit(1)
    })

    workers.push(worker)
  }

  return workers
}

export function closeWorkers(workers: types.Worker[]) {
  workers.forEach((worker) => worker.close())
}
