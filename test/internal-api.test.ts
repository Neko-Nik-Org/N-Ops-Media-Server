import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Sfu, startSfu } from './helpers/sfu.js'

let sfu: Sfu

beforeAll(async () => {
  sfu = await startSfu()
})

afterAll(async () => {
  await sfu?.stop()
})

describe('internal API', () => {
  it('answers /health without a secret', async () => {
    expect(await sfu.api('GET', '/health', undefined, '')).toEqual({ status: 200, body: { ok: true } })
  })

  it('refuses a missing or wrong secret', async () => {
    expect((await sfu.api('GET', '/internal/rooms', undefined, '')).status).toBe(401)
    expect((await sfu.api('GET', '/internal/rooms', undefined, 'x'.repeat(64))).status).toBe(401)
  })

  it('creates a room only once when called twice', async () => {
    expect((await sfu.api('POST', '/internal/rooms', { roomId: 'twice' })).status).toBe(200)
    expect((await sfu.api('POST', '/internal/rooms', { roomId: 'twice' })).status).toBe(200)
    const { body } = await sfu.api('GET', '/internal/rooms')
    expect(body.rooms.filter((r: { id: string }) => r.id === 'twice')).toHaveLength(1)
  })

  it('rejects a bad body', async () => {
    expect((await sfu.api('POST', '/internal/rooms', { roomId: '' })).status).toBe(400)
  })

  it('kicks a peer, who is closed with 4001', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'kick-room' })
    const alice = await sfu.join('kick-room', 'alice')
    expect((await sfu.api('DELETE', '/internal/rooms/kick-room/peers/alice')).status).toBe(204)
    expect(await alice.closed).toBe(4001)
    expect((await sfu.api('DELETE', '/internal/rooms/kick-room/peers/alice')).status).toBe(404)
  })

  it('closes a room and everyone in it', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'close-room' })
    const bob = await sfu.join('close-room', 'bob')
    expect((await sfu.api('DELETE', '/internal/rooms/close-room')).status).toBe(204)
    expect(await bob.closed).toBe(4001)
    expect((await sfu.api('DELETE', '/internal/rooms/close-room')).status).toBe(404)
  })
})
