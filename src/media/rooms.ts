import type { types } from 'mediasoup'
import { Room } from './room.js'
import type { WorkerData } from './workers.js'
import { mediaCodecs } from './codecs.js'

const rooms = new Map<string, Room>()
let workers: types.Worker<WorkerData>[] = []
let nextWorker = 0

export function setWorkers(list: types.Worker<WorkerData>[]) {
  workers = list
}

function pickWorker(): types.Worker<WorkerData> {
  const worker = workers[nextWorker % workers.length]
  if (!worker) throw new Error('No workers')
  nextWorker++
  return worker
}

const creating = new Map<string, Promise<Room>>()

export async function getOrCreateRoom(roomId: string) {
  const existing = rooms.get(roomId)
  if (existing) return existing

  let pending = creating.get(roomId)

  if (!pending) {
    const worker = pickWorker()
    pending = worker
      .createRouter({ mediaCodecs })
      .then(async (router) => {
        const speakerObserver = await router.createActiveSpeakerObserver({ interval: 300 })
        const room = new Room(roomId, router, speakerObserver, worker.appData.webRtcServer)
        rooms.set(roomId, room)
        return room
      })
      .finally(() => creating.delete(roomId))
    creating.set(roomId, pending)
  }
  return pending
}

export function removeRoom(room: Room) {
  if (rooms.get(room.id) !== room) return
  rooms.delete(room.id)
  room.close()
}

export function listRooms(): Room[] {
  return [...rooms.values()]
}

export function getRoom(roomId: string) {
  return rooms.get(roomId)
}

export function startIdleRoomSweeper(idleMs: number) {
  const timer = setInterval(
    () => {
      const now = Date.now()
      for (const room of rooms.values()) {
        if (room.emptySince === null) continue
        if (now - room.emptySince >= idleMs) {
          console.info(`closing idle room ${room.id}`)
          removeRoom(room)
        }
      }
    },
    Math.min(30_000, idleMs / 2),
  )
  timer.unref()
  return () => clearInterval(timer)
}
