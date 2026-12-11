import { config } from './config/index.js'
import { mediaCodecs } from './media/codecs.js'
import { closeWorkers, createWorkers } from './media/workers.js'

const startedAt = new Date().toISOString()



console.info(`n-ops-media-server starting (node ${process.version}) at ${startedAt}`)
const workers = await createWorkers()

const worker = workers[0]
if (!worker) {
    throw new Error("No mediasoup wroker started...")
}

const router = await worker.createRouter({ mediaCodecs })

console.log(worker?.pid, router?.id, JSON.stringify(router?.rtpCapabilities, null, 2));


console.log(router?.rtpCapabilities.headerExtensions, "Header extension")
const shutdown = () => {
    console.log("Shutting down server...");
    closeWorkers(workers)
    process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);