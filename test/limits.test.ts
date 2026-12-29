import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Sfu, eventually, startSfu } from './helpers/sfu.js'

let sfu: Sfu
let timed: Sfu

beforeAll(async () => {
  ;[sfu, timed] = await Promise.all([
    startSfu({ HEARTBEAT_INTERVAL_MS: '1000', MAX_PEERS_PER_ROOM: '4' }),
    startSfu({ MAX_ROOMS: '2', MAX_MEETING_DURATION_MS: '2000' }),
  ])
})

afterAll(async () => {
  await Promise.all([sfu?.stop(), timed?.stop()])
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('heartbeat', () => {
  it('removes a client that stops answering pings', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'hb' })
    const alive = await sfu.join('hb', 'alive')
    const dead = await sfu.connect(false)
    expect((await dead.request('join', { token: await sfu.token('hb', 'dead') })).ok).toBe(true)

    expect((await alive.waitForNotification('peerLeft', 4000)).data).toEqual({ peerId: 'dead' })
    expect(await dead.closed).toBe(1006)
    await sleep(1500)
    expect(alive.socket.readyState).toBe(alive.socket.OPEN)
    alive.close()
    await alive.closed
  })
})

describe('same user joins twice', () => {
  it('closes the old session with 4007 and keeps the new one', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'twice' })
    const bob = await sfu.join('twice', 'bob')
    const first = await sfu.join('twice', 'alice')
    const second = await sfu.join('twice', 'alice')

    expect(await first.closed).toBe(4007)
    await bob.waitForNotification('peerLeft')
    expect(bob.notifications.filter((n) => n.method === 'peerJoined')).toHaveLength(2)

    const { body } = await sfu.api('GET', '/internal/rooms')
    expect(body.rooms.find((r: { id: string }) => r.id === 'twice').peers.sort()).toEqual(['alice', 'bob'])
    expect(second.socket.readyState).toBe(second.socket.OPEN)

    const aliceEvents = () => sfu.events.filter((e) => e.data.roomId === 'twice' && e.data.userId === 'alice').map((e) => e.type)
    expect(await eventually(() => (aliceEvents().length === 3 ? aliceEvents() : undefined))).toEqual([
      'peer.joined',
      'peer.left',
      'peer.joined',
    ])
    second.close()
    bob.close()
  })
})

describe('room limits', () => {
  it('uses maxPeers from the Main API, and a rejoin still fits a full room', async () => {
    expect((await sfu.api('POST', '/internal/rooms', { roomId: 'small', maxPeers: 2 })).body).toMatchObject({
      id: 'small',
      maxPeers: 2,
      endsAt: null,
    })
    const a = await sfu.join('small', 'a')
    await sfu.join('small', 'b')
    await expect(sfu.join('small', 'c')).rejects.toThrow('room_full')
    await sfu.join('small', 'a')
    expect(await a.closed).toBe(4007)
  })

  it('refuses maxPeers above the server limit', async () => {
    expect((await sfu.api('POST', '/internal/rooms', { roomId: 'big', maxPeers: 5 })).status).toBe(400)
  })

  it('refuses a new room above MAX_ROOMS but still returns an existing one', async () => {
    expect((await timed.api('POST', '/internal/rooms', { roomId: 'r1' })).status).toBe(200)
    expect((await timed.api('POST', '/internal/rooms', { roomId: 'r2' })).status).toBe(200)
    expect((await timed.api('POST', '/internal/rooms', { roomId: 'r3' })).status).toBe(503)
    expect((await timed.api('POST', '/internal/rooms', { roomId: 'r1' })).status).toBe(200)
  })

  it('refuses maxDurationMs above the server limit', async () => {
    expect((await timed.api('POST', '/internal/rooms', { roomId: 'long', maxDurationMs: 60_000 })).status).toBe(400)
  })

  it('closes a room at its time limit with 4005', async () => {
    while ((await timed.api('GET', '/internal/rooms')).body.rooms.length > 0) await sleep(100)
    const created = await timed.api('POST', '/internal/rooms', { roomId: 'timed' })
    expect(created.body.endsAt).toBeGreaterThan(Date.now())

    const client = await timed.connect()
    const reply = await client.request('join', { token: await timed.token('timed', 'alice') })
    expect(reply.data.endsAt).toBe(created.body.endsAt)

    expect(await client.closed).toBe(4005)
    expect(
      await eventually(() => timed.events.find((e) => e.type === 'room.closed' && e.data.roomId === 'timed'), 3000),
    ).toMatchObject({ data: { reason: 'time_limit' } })
  })
})
