import { z } from 'zod'
const dtlsParametersSchema = z.object({
  role: z.enum(['auto', 'client', 'server']).optional(),
  fingerprints: z
    .array(
      z.object({
        algorithm: z.enum(['sha-1', 'sha-224', 'sha-256', 'sha-384', 'sha-512']),
        value: z.string(),
      }),
    )
    .min(1),
})

export const clientRequestSchema = z.discriminatedUnion('method', [
  z.object({
    id: z.number().int().positive(),
    method: z.literal('createWebRtcTransport'),
    data: z.object({ direction: z.enum(['send', 'recv']) }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('connectWebRtcTransport'),
    data: z.object({ transportId: z.string(), dtlsParameters: dtlsParametersSchema }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('produce'),
    data: z.object({
      transportId: z.string(),
      kind: z.literal('audio'),
      rtpParameters: z.looseObject({}),
    }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('consume'),
    data: z.object({
      transportId: z.string(),
      producerId: z.string(),
      rtpCapabilities: z.looseObject({}),
    }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('resumeConsumer'),
    data: z.object({ consumerId: z.string() }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('join'),
    data: z.object({
      token: z.string().min(1).max(2048),
    }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('restartIce'),
    data: z.object({ transportId: z.string() }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('setMuted'),
    data: z.object({ muted: z.boolean() }),
  }),
])

export type ClientRequest = z.infer<typeof clientRequestSchema>

export type ServerNotification =
  | { method: 'peerJoined'; data: { peerId: string } }
  | { method: 'peerLeft'; data: { peerId: string } }
  | { method: 'newProducer'; data: { peerId: string; producerId: string } }
  | { method: 'consumerClosed'; data: { consumerId: string } }
  | { method: 'peerMuted'; data: { peerId: string; muted: boolean } }
  | { method: 'activeSpeaker'; data: { peerId: string } }
