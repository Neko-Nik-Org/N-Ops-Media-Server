import type { types } from 'mediasoup'
import type { Peer } from './peer.js'

export class Room {
  readonly peers = new Map<string, Peer>()
  constructor(
    readonly id: string,
    readonly router: types.Router,
  ) {}

  close() {
    for (const peer of this.peers.values()) peer.close()
    this.router.close()
  }
}
