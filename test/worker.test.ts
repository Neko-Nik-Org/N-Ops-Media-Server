import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Sfu, eventually, startSfu } from './helpers/sfu.js'

let sfu: Sfu

function workerPid() {
  return Number(
    execFileSync('pgrep', ['-P', String(sfu.pid), '-f', 'mediasoup-worker'])
      .toString()
      .trim()
      .split('\n')[0],
  )
}

beforeAll(async () => {
  sfu = await startSfu()
})

afterAll(async () => {
  await sfu?.stop()
})

describe('worker crash', () => {
  it('closes its rooms with 4006, reports worker_died and starts a replacement', async () => {
    await sfu.api('POST', '/internal/rooms', { roomId: 'crash' })
    const alice = await sfu.join('crash', 'alice')
    const before = workerPid()

    process.kill(before, 'SIGKILL')

    expect(await alice.closed).toBe(4006)
    const closed = await eventually(() => sfu.events.find((e) => e.type === 'room.closed' && e.data.roomId === 'crash'))
    expect(closed.data.reason).toBe('worker_died')

    const after = await eventually(() => {
      try {
        const pid = workerPid()
        return pid !== before ? pid : undefined
      } catch {
        return undefined
      }
    }, 5000)
    expect(after).toBeGreaterThan(0)

    await sfu.api('POST', '/internal/rooms', { roomId: 'after-crash' })
    const bob = await sfu.join('after-crash', 'bob')
    bob.close()
    await bob.closed
  })
})
