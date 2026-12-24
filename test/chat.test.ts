import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Sfu, startSfu } from './helpers/sfu.js'

let sfu: Sfu

beforeAll(async () => {
  sfu = await startSfu({ CHAT_MESSAGES_PER_SECOND: '1', CHAT_BURST: '3' })
  await sfu.api('POST', '/internal/rooms', { roomId: 'chat' })
})

afterAll(async () => {
  await sfu?.stop()
})

describe('chat', () => {
  it('delivers a message to everyone else with sender, id and time', async () => {
    const alice = await sfu.join('chat', 'alice')
    const bob = await sfu.join('chat', 'bob')
    const reply = await alice.request('chatMessage', { text: '  hello team  ' })
    expect(reply.ok).toBe(true)

    const received = await bob.waitForNotification('chatMessage')
    expect(received.data).toEqual({ id: reply.data.id, peerId: 'alice', text: 'hello team', ts: reply.data.ts })
    expect(alice.notifications.some((n) => n.method === 'chatMessage')).toBe(false)

    alice.close()
    bob.close()
    await Promise.all([alice.closed, bob.closed])
  })

  it('refuses empty and oversized messages', async () => {
    const alice = await sfu.join('chat', 'alice2')
    expect((await alice.request('chatMessage', { text: '   ' })).error).toBe('invalid_request')
    expect((await alice.request('chatMessage', { text: 'x'.repeat(2001) })).error).toBe('invalid_request')
    alice.close()
    await alice.closed
  })

  it('limits chat spam without closing the connection', async () => {
    const alice = await sfu.join('chat', 'alice3')
    const replies = []
    for (let i = 0; i < 5; i++) replies.push(await alice.request('chatMessage', { text: `spam ${i}` }))
    expect(replies.map((r) => r.ok)).toEqual([true, true, true, false, false])
    expect(replies[3]?.error).toBe('rate_limited')
    expect(alice.socket.readyState).toBe(alice.socket.OPEN)
    alice.close()
    await alice.closed
  })

  it('never writes chat text to the log', async () => {
    const alice = await sfu.join('chat', 'alice4')
    await alice.request('chatMessage', { text: 'secret-incident-detail-42' })
    alice.close()
    await alice.closed
    expect(sfu.output()).not.toContain('secret-incident-detail-42')
  })
})
