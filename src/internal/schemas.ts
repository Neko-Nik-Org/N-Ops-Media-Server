import { z } from 'zod'

const id = z.string().min(1).max(100)

export const createRoomSchema = z.object({ roomId: id })

export const roomParamsSchema = z.object({ roomId: id })

export const peerParamsSchema = z.object({ roomId: id, peerId: id })
