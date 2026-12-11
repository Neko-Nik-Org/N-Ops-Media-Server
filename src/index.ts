import { config } from './config/index.js'

const startedAt = new Date().toISOString()

console.info(`n-ops-media-server starting (node ${process.version}) at ${startedAt}`)
console.info('config:', config)
