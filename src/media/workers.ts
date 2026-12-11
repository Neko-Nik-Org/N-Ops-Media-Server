import * as mediasoup from 'mediasoup'
import type { types } from 'mediasoup'
import { config } from '../config/index.js'


export async function createWorkers(): Promise<types.Worker[]> {

    const workers: types.Worker[] = []

    for (let i = 0; i < config.mediasoup.numWorkers; i++) {

        const worker = await mediasoup.createWorker({ logLevel: config.mediasoup.logLevel })

        worker.on("died", (error) => {
            console.error(`Mediasoup worker died - id:${worker.pid} `, error)
            process.exit(1)
        })

        workers.push(worker)

    }

    return workers
}

export function closeWorkers(workers: types.Worker[]) {
    workers.forEach(worker => worker.close());
}