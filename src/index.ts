// Entry point of the N-Ops Media Server.
// For now it only proves the toolchain works; later it will start the
// mediasoup workers, the public WebSocket server and the internal API.

const startedAt = new Date().toISOString()

console.info(`n-ops-media-server starting (node ${process.version}) at ${startedAt}`)
