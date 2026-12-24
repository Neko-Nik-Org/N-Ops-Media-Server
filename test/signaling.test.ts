import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Sfu, startSfu } from './helpers/sfu.js'

let sfu: Sfu

beforeAll(async () => {
  sfu = await startSfu({ JOIN_TIMEOUT_MS: '1000', MESSAGES_PER_SECOND: '2', MESSAGE_BURST: '5', MAX_PEERS_PER_ROOM: '2' })
  await sfu.api('POST', '/internal/rooms', { roomId: 'room-1' })
})

afterAll(async () => {
  await sfu?.stop()
})

describe('signaling', () => {
  it('requires join before anything else', async () => {
    const client = await sfu.connect()
    expect(await client.request('createWebRtcTransport', { direction: 'send' })).toMatchObject({
      ok: false,
      error: 'not_joined',
    })
    client.close()
  })

  it('rejects bad JSON and unknown methods but keeps the socket open', async () => {
    const client = await sfu.connect()
    client.sendRaw('{not json')
    expect((await client.request('doSomethingEvil', {})).error).toBe('invalid_request')
    expect(client.socket.readyState).toBe(client.socket.OPEN)
    client.close()
  })

  it('closes a socket that never joins (4002)', async () => {
    const client = await sfu.connect()
    expect(await client.closed).toBe(4002)
  })

  it('closes a socket that floods messages (4003)', async () => {
    const client = await sfu.connect()
    for (let i = 0; i < 20; i++) client.sendRaw('{}')
    expect(await client.closed).toBe(4003)
  })

  it('tells others about joins and leaves', async () => {
    const alice = await sfu.join('room-1', 'alice')
    const bob = await sfu.join('room-1', 'bob')
    expect((await alice.waitForNotification('peerJoined')).data).toEqual({ peerId: 'bob', name: 'bob', role: 'participant' })
    bob.close()
    expect((await alice.waitForNotification('peerLeft')).data).toEqual({ peerId: 'bob' })
    alice.close()
    await alice.closed
  })

  it('refuses a third peer when the room is full', async () => {
    const a = await sfu.join('room-1', 'a')
    const b = await sfu.join('room-1', 'b')
    await expect(sfu.join('room-1', 'c')).rejects.toThrow('room_full')
    a.close()
    b.close()
  })

  it('only lets a peer touch its own transports', async () => {
    const alice = await sfu.join('room-1', 'alice2')
    const bob = await sfu.join('room-1', 'bob2')
    const transport = await alice.request('createWebRtcTransport', { direction: 'send' })
    expect(transport.ok).toBe(true)
    expect(await bob.request('restartIce', { transportId: transport.data.id })).toMatchObject({
      ok: false,
      error: 'not_found',
    })
    alice.close()
    bob.close()
  })
})
