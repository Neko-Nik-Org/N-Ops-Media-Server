import { z } from 'zod'
import { sourceKinds, type MediaSource } from '../media/codecs.js'

const sourceSchema = z.enum(Object.keys(sourceKinds) as [MediaSource, ...MediaSource[]])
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
      kind: z.enum(['audio', 'video']),
      source: sourceSchema,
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
    method: z.literal('kickPeer'),
    data: z.object({ peerId: z.string() }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('mutePeer'),
    data: z.object({ peerId: z.string(), source: sourceSchema.default('mic') }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('endMeeting'),
    data: z.object({}).optional(),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('chatMessage'),
    data: z.object({ text: z.string().trim().min(1).max(2000) }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('pauseProducer'),
    data: z.object({ producerId: z.string() }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('resumeProducer'),
    data: z.object({ producerId: z.string() }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('closeProducer'),
    data: z.object({ producerId: z.string() }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('pauseConsumer'),
    data: z.object({ consumerId: z.string() }),
  }),
  z.object({
    id: z.number().int().positive(),
    method: z.literal('setConsumerPreferredLayers'),
    data: z.object({
      consumerId: z.string(),
      spatialLayer: z.number().int().min(0).max(2),
      temporalLayer: z.number().int().min(0).max(2).optional(),
    }),
  }),
])

export type ClientRequest = z.infer<typeof clientRequestSchema>

export type ProducerInfo = { producerId: string; kind: 'audio' | 'video'; source: MediaSource; paused: boolean }

export type PeerInfo = { peerId: string; name: string; role: 'host' | 'participant' }

export type ServerNotification =
  | { method: 'peerJoined'; data: PeerInfo }
  | { method: 'mutedByHost'; data: { producerId: string; source: MediaSource; by: string } }
  | { method: 'peerLeft'; data: { peerId: string } }
  | { method: 'newProducer'; data: ProducerInfo & { peerId: string } }
  | { method: 'producerPaused'; data: { peerId: string; producerId: string; source: MediaSource; paused: boolean } }
  | { method: 'consumerClosed'; data: { consumerId: string } }
  | { method: 'activeSpeaker'; data: { peerId: string } }
  | { method: 'chatMessage'; data: { id: string; peerId: string; text: string; ts: string } }
