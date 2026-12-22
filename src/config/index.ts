import { parseEnv } from './env.js'

const env = parseEnv()

export const config = {
  mediasoup: {
    logLevel: env.MEDIASOUP_LOG_LEVEL,
    numWorkers: env.NUM_WORKERS,
  },
  rtc: {
    listenIp: env.RTC_LISTEN_IP,
    announcedAddress: env.RTC_ANNOUNCED_ADDRESS,
    minPort: env.RTC_MIN_PORT,
    maxPort: env.RTC_MAX_PORT,
  },
  signaling: {
    host: env.WS_HOST,
    port: env.WS_PORT,
  },
  internal: {
    host: env.INTERNAL_HOST,
    port: env.INTERNAL_PORT,
    secret: env.INTERNAL_API_SECRET,
  },
  auth: {
    publicKeyPath: env.JOIN_TOKEN_PUBLIC_KEY_PATH,
  },
  limits: {
    maxPeersPerRoom: env.MAX_PEERS_PER_ROOM,
    joinTimeoutMs: env.JOIN_TIMEOUT_MS,
    messagesPerSecond: env.MESSAGES_PER_SECOND,
    messageBurst: env.MESSAGE_BURST,
    roomIdleTimeoutMs: env.ROOM_IDLE_TIMEOUT_MS,
  },
} as const

export type Config = typeof config
