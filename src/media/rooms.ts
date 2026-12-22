import type { types } from 'mediasoup'
import { Room } from './room.js'
import { mediaCodecs } from './codecs.js'

const rooms = new Map<string, Room>()
let workers: types.Worker[] = []
let nextWorker = 0

export function setWorkers(list: types.Worker[]) {
  workers = list
}

function pickWorker(): types.Worker {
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
    pending = pickWorker()
      .createRouter({ mediaCodecs })
      .then((router) => {
        const room = new Room(roomId, router)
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
