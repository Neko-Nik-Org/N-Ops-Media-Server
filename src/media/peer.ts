import type { types } from 'mediasoup'

export class Peer {
  readonly transports = new Map<string, types.WebRtcTransport>()
  readonly producers = new Map<string, types.Producer>()
  readonly consumers = new Map<string, types.Consumer>()

  constructor(readonly id: string) {}

  close() {
    for (const transport of this.transports.values()) transport.close()
  }
}
