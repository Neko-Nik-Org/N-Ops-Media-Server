import type { types } from 'mediasoup'
import { EventEmitter } from 'node:events'
import type { Peer, PeerCloseReason } from './peer.js'

export class Room extends EventEmitter<{
  activeSpeaker: [peerId: string]
}> {
  readonly peers = new Map<string, Peer>()
  emptySince: number | null = Date.now()
  activeSpeakerId: string | null = null
  constructor(
    readonly id: string,
    readonly router: types.Router,
    readonly speakerObserver: types.ActiveSpeakerObserver,
    readonly webRtcServer: types.WebRtcServer,
    readonly maxPeers: number,
    readonly endsAt: number | null,
  ) {
    super()
    speakerObserver.on('dominantspeaker', ({ producer }) => {
      const peerId = producer.appData.peerId
      if (typeof peerId !== 'string') return
      this.activeSpeakerId = peerId
      this.emit('activeSpeaker', peerId)
    })
  }

  addPeer(peer: Peer) {
    this.peers.set(peer.id, peer)
    this.emptySince = null
  }

  removePeer(peer: Peer) {
    if (this.peers.get(peer.id) !== peer) return
    this.peers.delete(peer.id)
    if (this.peers.size === 0) this.emptySince = Date.now()
  }

  close(reason: PeerCloseReason) {
    for (const peer of this.peers.values()) peer.close(reason)
    this.router.close()
  }
}
