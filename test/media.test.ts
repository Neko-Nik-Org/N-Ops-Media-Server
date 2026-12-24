import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Sfu, type TestClient, startSfu } from './helpers/sfu.js'

let sfu: Sfu

const audioRtp = (ssrc: number) => ({
  codecs: [{ mimeType: 'audio/opus', payloadType: 100, clockRate: 48000, channels: 2 }],
  encodings: [{ ssrc }],
})
const videoRtp = (ssrc: number) => ({
  codecs: [{ mimeType: 'video/VP8', payloadType: 101, clockRate: 90000 }],
  encodings: [{ ssrc }],
})

async function sendTransport(client: TestClient) {
  const reply = await client.request('createWebRtcTransport', { direction: 'send' })
  return reply.data.id as string
}

beforeAll(async () => {
  sfu = await startSfu()
  await sfu.api('POST', '/internal/rooms', { roomId: 'media' })
})

afterAll(async () => {
  await sfu?.stop()
})

describe('media sources', () => {
  it('lets a peer send mic, camera and screen at the same time', async () => {
    const alice = await sfu.join('media', 'alice')
    const transportId = await sendTransport(alice)
    const mic = await alice.request('produce', { transportId, kind: 'audio', source: 'mic', rtpParameters: audioRtp(1) })
    const camera = await alice.request('produce', { transportId, kind: 'video', source: 'camera', rtpParameters: videoRtp(2) })
    const screen = await alice.request('produce', { transportId, kind: 'video', source: 'screen', rtpParameters: videoRtp(3) })
    expect([mic.ok, camera.ok, screen.ok]).toEqual([true, true, true])

    const second = await alice.request('produce', { transportId, kind: 'video', source: 'camera', rtpParameters: videoRtp(4) })
    expect(second).toMatchObject({ ok: false, error: 'not_allowed' })

    const wrongKind = await alice.request('produce', {
      transportId,
      kind: 'video',
      source: 'screen-audio',
      rtpParameters: videoRtp(5),
    })
    expect(wrongKind).toMatchObject({ ok: false, error: 'invalid_request' })

    const bob = await sfu.connect()
    const join = await bob.request('join', { token: await sfu.token('media', 'bob') })
    const aliceInfo = join.data.peers.find((p: { id: string }) => p.id === 'alice')
    expect(aliceInfo.producers.map((p: { source: string }) => p.source).sort()).toEqual(['camera', 'mic', 'screen'])

    alice.close()
    bob.close()
    await Promise.all([alice.closed, bob.closed])
  })

  it('announces new producers with their source and pause state', async () => {
    const alice = await sfu.join('media', 'alice2')
    const bob = await sfu.join('media', 'bob2')
    const transportId = await sendTransport(alice)
    const camera = await alice.request('produce', { transportId, kind: 'video', source: 'camera', rtpParameters: videoRtp(10) })

    const announced = await bob.waitForNotification('newProducer')
    expect(announced.data).toEqual({
      peerId: 'alice2',
      producerId: camera.data.id,
      kind: 'video',
      source: 'camera',
      paused: false,
    })

    expect((await alice.request('pauseProducer', { producerId: camera.data.id })).ok).toBe(true)
    const paused = await bob.waitForNotification('producerPaused')
    expect(paused.data).toEqual({ peerId: 'alice2', producerId: camera.data.id, source: 'camera', paused: true })

    alice.close()
    bob.close()
    await Promise.all([alice.closed, bob.closed])
  })

  it('only lets the owner pause or close a producer', async () => {
    const alice = await sfu.join('media', 'alice3')
    const bob = await sfu.join('media', 'bob3')
    const transportId = await sendTransport(alice)
    const mic = await alice.request('produce', { transportId, kind: 'audio', source: 'mic', rtpParameters: audioRtp(20) })

    expect((await bob.request('pauseProducer', { producerId: mic.data.id })).error).toBe('not_found')
    expect((await bob.request('closeProducer', { producerId: mic.data.id })).error).toBe('not_found')

    alice.close()
    bob.close()
    await Promise.all([alice.closed, bob.closed])
  })

  it('tells viewers when a screen share stops', async () => {
    const alice = await sfu.join('media', 'alice4')
    const bob = await sfu.join('media', 'bob4')
    const transportId = await sendTransport(alice)
    const screen = await alice.request('produce', { transportId, kind: 'video', source: 'screen', rtpParameters: videoRtp(30) })

    const recv = await bob.request('createWebRtcTransport', { direction: 'recv' })
    const caps = (await sfu.connect().then(async (c) => {
      const r = await c.request('join', { token: await sfu.token('media', 'caps') })
      c.close()
      return r.data.routerRtpCapabilities
    })) as object
    const consumer = await bob.request('consume', {
      transportId: recv.data.id,
      producerId: screen.data.id,
      rtpCapabilities: caps,
    })
    expect(consumer.data).toMatchObject({ kind: 'video', source: 'screen', producerPaused: false })

    expect((await alice.request('closeProducer', { producerId: screen.data.id })).ok).toBe(true)
    expect((await bob.waitForNotification('consumerClosed')).data).toEqual({ consumerId: consumer.data.id })

    alice.close()
    bob.close()
    await Promise.all([alice.closed, bob.closed])
  })
})
