import { describe, expect, it } from 'vitest'
import { startSfu } from './helpers/sfu.js'

describe('shutdown', () => {
  it('closes joined clients with 1001 so they rejoin, not 4005', async () => {
    const sfu = await startSfu()
    await sfu.api('POST', '/internal/rooms', { roomId: 'bye' })
    const alice = await sfu.join('bye', 'alice')
    const idle = await sfu.connect()
    await sfu.stop()
    expect(await alice.closed).toBe(1001)
    expect(await idle.closed).toBe(1001)
  })
})
