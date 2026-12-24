import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Sfu, eventually, startSfu } from './helpers/sfu.js'

let sfu: Sfu

const audioRtp = {
  codecs: [{ mimeType: 'audio/opus', payloadType: 100, clockRate: 48000, channels: 2 }],
  encodings: [{ ssrc: 7 }],
}

beforeAll(async () => {
  sfu = await startSfu()
})

afterAll(async () => {
  await sfu?.stop()
})

describe('host controls', () => {
  it('shares names and roles with the room', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'names' })
    const host = await sfu.join('names', 'u-host', { role: 'host', name: 'Nik' })
    const guest = await sfu.connect()
    const reply = await guest.request('join', { token: await sfu.token('names', 'u-guest', { name: 'Guest Ravi' }) })
    expect(reply.data).toMatchObject({ peerId: 'u-guest', name: 'Guest Ravi', role: 'participant' })
    expect(reply.data.peers[0]).toMatchObject({ id: 'u-host', name: 'Nik', role: 'host' })
    expect((await host.waitForNotification('peerJoined')).data).toEqual({
      peerId: 'u-guest',
      name: 'Guest Ravi',
      role: 'participant',
    })
    host.close()
    guest.close()
    await Promise.all([host.closed, guest.closed])
  })

  it('refuses host actions from a participant', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'no-power' })
    const alice = await sfu.join('no-power', 'alice')
    const bob = await sfu.join('no-power', 'bob')
    expect((await alice.request('kickPeer', { peerId: 'bob' })).error).toBe('not_allowed')
    expect((await alice.request('mutePeer', { peerId: 'bob' })).error).toBe('not_allowed')
    expect((await alice.request('endMeeting')).error).toBe('not_allowed')
    alice.close()
    bob.close()
    await Promise.all([alice.closed, bob.closed])
  })

  it('lets the host kick someone', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'kick' })
    const host = await sfu.join('kick', 'host', { role: 'host' })
    const bob = await sfu.join('kick', 'bob')
    expect((await host.request('kickPeer', { peerId: 'bob' })).ok).toBe(true)
    expect(await bob.closed).toBe(4001)
    expect((await host.request('kickPeer', { peerId: 'host' })).error).toBe('not_allowed')
    host.close()
    await host.closed
  })

  it('lets the host mute someone, who is told about it', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'mute' })
    const host = await sfu.join('mute', 'host', { role: 'host' })
    const bob = await sfu.join('mute', 'bob')
    const carol = await sfu.join('mute', 'carol')
    const transport = await bob.request('createWebRtcTransport', { direction: 'send' })
    const mic = await bob.request('produce', {
      transportId: transport.data.id,
      kind: 'audio',
      source: 'mic',
      rtpParameters: audioRtp,
    })

    expect((await host.request('mutePeer', { peerId: 'bob' })).ok).toBe(true)
    expect((await bob.waitForNotification('mutedByHost')).data).toEqual({ producerId: mic.data.id, source: 'mic', by: 'host' })
    expect((await carol.waitForNotification('producerPaused')).data).toMatchObject({ peerId: 'bob', paused: true })
    expect((await host.request('mutePeer', { peerId: 'bob', source: 'camera' })).error).toBe('not_found')

    for (const c of [host, bob, carol]) c.close()
    await Promise.all([host.closed, bob.closed, carol.closed])
  })

  it('lets the host end the meeting for everyone', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'end' })
    const host = await sfu.join('end', 'host', { role: 'host' })
    const bob = await sfu.join('end', 'bob')
    expect((await host.request('endMeeting')).ok).toBe(true)
    expect(await bob.closed).toBe(4005)
    expect(await host.closed).toBe(4005)
    expect((await sfu.api('GET', '/internal/rooms')).body.rooms.some((r: { id: string }) => r.id === 'end')).toBe(false)
    const closed = await eventually(() => sfu.events.find((e) => e.type === 'room.closed' && e.data.roomId === 'end'))
    expect(closed.data.reason).toBe('host')
  })
})
