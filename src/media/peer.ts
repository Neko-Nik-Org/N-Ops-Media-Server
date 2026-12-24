import type { types } from 'mediasoup'
import { EventEmitter } from 'node:events'
import type { MediaSource } from './codecs.js'

export type ProducerData = { peerId: string; source: MediaSource }

export class Peer extends EventEmitter<{ close: [] }> {
  readonly transports = new Map<string, types.WebRtcTransport>()
  readonly producers = new Map<string, types.Producer<ProducerData>>()
  readonly consumers = new Map<string, types.Consumer>()
  closed = false
  constructor(readonly id: string) {
    super()
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const transport of this.transports.values()) transport.close()
    this.emit('close')
  }
}
