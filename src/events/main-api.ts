import { createHmac, randomUUID } from 'node:crypto'
import { config } from '../config/index.js'
import type { RoomCloseReason } from '../media/rooms.js'

export type { RoomCloseReason }

export type SfuEvent =
  | { type: 'peer.joined'; data: { roomId: string; userId: string } }
  | { type: 'peer.left'; data: { roomId: string; userId: string } }
  | { type: 'room.closed'; data: { roomId: string; reason: RoomCloseReason } }

type Envelope = SfuEvent & { id: string; ts: string }

const MAX_QUEUE = 1000
const MAX_ATTEMPTS = 5
const queue: Envelope[] = []
let sending: Promise<void> | null = null

export function emitEvent(event: SfuEvent) {
  if (!config.events.webhookUrl) return
  if (queue.length >= MAX_QUEUE) {
    const dropped = queue.shift()
    console.warn(`event queue full, dropped ${dropped?.type} ${dropped?.id}`)
  }
  queue.push({ ...event, id: randomUUID(), ts: new Date().toISOString() })
  sending ??= drain().finally(() => (sending = null))
}

export async function flushEvents(timeoutMs: number) {
  if (!sending) return
  await Promise.race([sending, new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())])
  if (queue.length > 0) console.warn(`${queue.length} events not delivered before shutdown`)
}

async function drain() {
  while (queue.length > 0) {
    const event = queue[0]!
    await deliver(event)
    queue.shift()
  }
}

async function deliver(event: Envelope) {
  const body = JSON.stringify(event)
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const timestamp = Math.floor(Date.now() / 1000).toString()
      const signature = createHmac('sha256', config.events.webhookSecret).update(`${timestamp}.${body}`).digest('hex')
      const res = await fetch(config.events.webhookUrl!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-nops-timestamp': timestamp,
          'x-nops-signature': `v1=${signature}`,
        },
        body,
        signal: AbortSignal.timeout(5000),
      })
      if (res.ok) return
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        console.warn(`event ${event.type} ${event.id} rejected with ${res.status}, not retrying`)
        return
      }
      console.warn(`event ${event.type} ${event.id} got ${res.status} (attempt ${attempt})`)
    } catch (err) {
      console.warn(`event ${event.type} ${event.id} failed (attempt ${attempt}): ${err instanceof Error ? err.message : err}`)
    }
    if (attempt < MAX_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 2 ** (attempt - 1) * 1000))
  }
  console.error(`event ${event.type} ${event.id} dropped after ${MAX_ATTEMPTS} attempts`)
}
