import { generateKeyPair } from 'jose'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type Sfu, startSfu } from './helpers/sfu.js'

let sfu: Sfu

beforeAll(async () => {
  sfu = await startSfu()
})

afterAll(async () => {
  await sfu?.stop()
})

beforeEach(async () => {
  await sfu.api('POST', '/internal/rooms', { roomId: 'room-1' })
})

async function joinWith(token: string) {
  const client = await sfu.connect()
  const reply = await client.request('join', { token })
  client.close()
  return reply
}

describe('join tokens', () => {
  it('accepts a valid token and returns the room state', async () => {
    const client = await sfu.connect()
    const reply = await client.request('join', { token: await sfu.token('room-1', 'alice') })
    expect(reply.ok).toBe(true)
    expect(reply.data).toMatchObject({ peerId: 'alice', roomId: 'room-1', peers: [] })
    expect(reply.data.routerRtpCapabilities.codecs.length).toBeGreaterThan(0)
    client.close()
  })

  it('refuses a token used twice', async () => {
    const token = await sfu.token('room-1', 'bob')
    expect((await joinWith(token)).ok).toBe(true)
    expect(await joinWith(token)).toMatchObject({ ok: false, error: 'unauthorized' })
  })

  it('refuses a token signed with another key', async () => {
    const { privateKey } = await generateKeyPair('EdDSA')
    expect(await joinWith(await sfu.token('room-1', 'mallory', { key: privateKey }))).toMatchObject({
      ok: false,
      error: 'unauthorized',
    })
  })

  it('refuses an expired token', async () => {
    expect(await joinWith(await sfu.token('room-1', 'carol', { ttl: '-10s' }))).toMatchObject({
      ok: false,
      error: 'unauthorized',
    })
  })

  it('refuses the wrong issuer or audience', async () => {
    expect((await joinWith(await sfu.token('room-1', 'dave', { issuer: 'someone-else' }))).error).toBe('unauthorized')
    expect((await joinWith(await sfu.token('room-1', 'dave', { audience: 'other-service' }))).error).toBe('unauthorized')
  })

  it('refuses a token whose payload was edited', async () => {
    const [header, , signature] = (await sfu.token('room-1', 'erin')).split('.')
    const payload = Buffer.from(
      JSON.stringify({ room: 'room-1', sub: 'admin', iss: 'nops-main-api', aud: 'nops-sfu', iat: 1, exp: 9999999999, jti: 'x' }),
    ).toString('base64url')
    expect((await joinWith(`${header}.${payload}.${signature}`)).error).toBe('unauthorized')
  })

  it('refuses a room that was never created', async () => {
    expect((await joinWith(await sfu.token('no-such-room', 'frank'))).error).toBe('room_not_found')
  })

  it('never writes a token to the log', async () => {
    const token = await sfu.token('room-1', 'grace', { ttl: '-10s' })
    await joinWith(token)
    expect(sfu.output()).not.toContain(token.split('.')[2])
  })
})
