import type { types } from 'mediasoup'
import type { Peer } from './peer.js'

export class Room {
  readonly peers = new Map<string, Peer>()
  emptySince: number | null = Date.now()
  constructor(
    readonly id: string,
    readonly router: types.Router,
  ) {}

  addPeer(peer: Peer) {
    this.peers.set(peer.id, peer)
    this.emptySince = null
  }

  removePeer(peer: Peer) {
    if (this.peers.get(peer.id) !== peer) return
    this.peers.delete(peer.id)
    if (this.peers.size === 0) this.emptySince = Date.now()
  }

  close() {
    for (const peer of this.peers.values()) peer.close()
    this.router.close()
  }
}
