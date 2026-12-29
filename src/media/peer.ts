import type { types } from 'mediasoup'
import { EventEmitter } from 'node:events'
import type { MediaSource } from './codecs.js'

export type ProducerData = { peerId: string; source: MediaSource }
export type PeerRole = 'host' | 'participant'
export type PeerCloseReason = 'left' | 'kicked' | 'replaced' | 'room_closed' | 'server_error' | 'shutdown'

export class Peer extends EventEmitter<{ close: [reason: PeerCloseReason] }> {
  readonly transports = new Map<string, types.WebRtcTransport>()
  readonly producers = new Map<string, types.Producer<ProducerData>>()
  readonly consumers = new Map<string, types.Consumer>()
  closed = false
  constructor(
    readonly id: string,
    readonly role: PeerRole,
    readonly name: string,
  ) {
    super()
  }

  close(reason: PeerCloseReason) {
    if (this.closed) return
    this.closed = true
    for (const transport of this.transports.values()) transport.close()
    this.emit('close', reason)
  }
}
