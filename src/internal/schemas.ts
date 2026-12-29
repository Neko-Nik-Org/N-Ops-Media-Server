import { z } from 'zod'

const id = z.string().min(1).max(100)

export const createRoomSchema = z.object({
  roomId: id,
  maxPeers: z.number().int().min(1).optional(),
  maxDurationMs: z.number().int().min(60_000).max(604_800_000).optional(),
})

export const roomParamsSchema = z.object({ roomId: id })

export const peerParamsSchema = z.object({ roomId: id, peerId: id })
