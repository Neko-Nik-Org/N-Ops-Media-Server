import { z } from 'zod'

export const clientRequestSchema = z.discriminatedUnion('method', [
  z.object({
    id: z.number().int().positive(),
    method: z.literal('getRouterRtpCapabilities'),
  }),
])

export type ClientRequest = z.infer<typeof clientRequestSchema>

export type ServerNotification = { method: 'newProducer'; data: { producerId: string } }
