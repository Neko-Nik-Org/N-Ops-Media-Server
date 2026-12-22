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

    // UDP/TCP port range for media. Must be open in the firewall.
    RTC_MIN_PORT: port.default(40000),
    RTC_MAX_PORT: port.default(40099),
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
    ROOM_IDLE_TIMEOUT_MS: z.coerce.number().int().min(5000).max(86_400_000).default(300_000),
  })
  .refine((env) => env.RTC_MIN_PORT <= env.RTC_MAX_PORT, {
    message: 'RTC_MIN_PORT must be <= RTC_MAX_PORT',
    path: ['RTC_MIN_PORT'],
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
