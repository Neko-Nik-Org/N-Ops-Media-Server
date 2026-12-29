import { availableParallelism } from 'node:os'
import { z } from 'zod'

const port = z.coerce.number().int().min(1024).max(65535)

const EnvSchema = z
  .object({
    MEDIASOUP_LOG_LEVEL: z.enum(['debug', 'warn', 'error', 'none']).default('warn'),
    NUM_WORKERS: z.coerce.number().int().min(1).default(availableParallelism()),

    // Network interface the media (RTP) ports listen on
    RTC_LISTEN_IP: z.string().trim().min(1).default('0.0.0.0'),

    // Public IP or DNS name
    RTC_ANNOUNCED_ADDRESS: z.string().trim().min(1).optional(),

    // First media port (UDP + TCP). Worker i listens on RTC_PORT + i. Must be open in the firewall.
    RTC_PORT: port.default(40000),
    WS_HOST: z.string().trim().min(1).default('127.0.0.1'),
    WS_PORT: port.default(4443),
    INTERNAL_HOST: z.string().trim().min(1).default('127.0.0.1'),
    INTERNAL_PORT: port.default(4480),
    INTERNAL_API_SECRET: z.string().min(32),
    JOIN_TOKEN_PUBLIC_KEY_PATH: z.string().trim().min(1),
    MAX_PEERS_PER_ROOM: z.coerce.number().int().min(1).max(100).default(20),
    JOIN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
    MESSAGES_PER_SECOND: z.coerce.number().int().min(1).max(1000).default(20),
    MESSAGE_BURST: z.coerce.number().int().min(1).max(1000).default(60),
    MAX_ROOMS: z.coerce.number().int().min(1).max(10_000).default(100),
    MAX_MEETING_DURATION_MS: z.coerce.number().int().min(0).max(604_800_000).default(0),
    HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1000).max(60_000).default(10_000),
    ROOM_IDLE_TIMEOUT_MS: z.coerce.number().int().min(5000).max(86_400_000).default(300_000),
    CHAT_MESSAGES_PER_SECOND: z.coerce.number().min(0.1).max(100).default(1),
    CHAT_BURST: z.coerce.number().int().min(1).max(100).default(5),
    MAX_INCOMING_BITRATE: z.coerce.number().int().min(100_000).max(50_000_000).default(5_000_000),
    INITIAL_OUTGOING_BITRATE: z.coerce.number().int().min(100_000).max(50_000_000).default(1_000_000),
    MAIN_API_WEBHOOK_URL: z.url({ protocol: /^https?$/ }).optional(),
    MAIN_API_WEBHOOK_SECRET: z.string().min(32).optional(),
  })
  .refine((env) => !env.MAIN_API_WEBHOOK_URL || env.MAIN_API_WEBHOOK_SECRET, {
    message: 'MAIN_API_WEBHOOK_SECRET is required when MAIN_API_WEBHOOK_URL is set',
    path: ['MAIN_API_WEBHOOK_SECRET'],
  })

export type Env = z.infer<typeof EnvSchema>

export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const raw = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''))

  const parsed = EnvSchema.safeParse(raw)

  if (!parsed.success) {
    console.error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`)
    process.exit(1)
  }

  return parsed.data
}
