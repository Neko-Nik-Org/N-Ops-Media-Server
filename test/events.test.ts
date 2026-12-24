import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Sfu, eventually, startSfu } from './helpers/sfu.js'

let sfu: Sfu

beforeAll(async () => {
  sfu = await startSfu()
})

afterAll(async () => {
  await sfu?.stop()
})

describe('webhook events', () => {
  it('sends signed peer.joined, peer.left and room.closed in order', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'ev-room' })
    const alice = await sfu.join('ev-room', 'alice')
    alice.close()
    await alice.closed
    await sfu.api('DELETE', '/internal/rooms/ev-room')

    const types = await eventually(() => {
      const list = sfu.events.filter((e) => e.data.roomId === 'ev-room').map((e) => e.type)
      return list.length === 3 ? list : undefined
    })
    expect(types).toEqual(['peer.joined', 'peer.left', 'room.closed'])
    expect(sfu.events.find((e) => e.type === 'room.closed')?.data).toEqual({ roomId: 'ev-room', reason: 'api' })
  })

  it('sends peer.left for everyone before room.closed when a room is deleted with people inside', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'busy-room' })
    await sfu.join('busy-room', 'alice')
    await sfu.join('busy-room', 'bob')
    await sfu.api('DELETE', '/internal/rooms/busy-room')

    const types = await eventually(() => {
      const list = sfu.events.filter((e) => e.data.roomId === 'busy-room').map((e) => e.type)
      return list.length === 5 ? list : undefined
    })
    expect(types).toEqual(['peer.joined', 'peer.joined', 'peer.left', 'peer.left', 'room.closed'])
  })

  it('gives every event a unique id and a timestamp', () => {
    const ids = sfu.events.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const event of sfu.events) expect(Number.isNaN(Date.parse(event.ts))).toBe(false)
  })
})
