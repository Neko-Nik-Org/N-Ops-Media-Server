import { Room } from './room.js'
import { EventEmitter } from 'node:events'
import { pickWorker } from './workers.js'
import { mediaCodecs } from './codecs.js'

export type RoomCloseReason = 'api' | 'host' | 'idle' | 'worker_died' | 'shutdown'

const rooms = new Map<string, Room>()
export const roomEvents = new EventEmitter<{ closed: [room: Room, reason: RoomCloseReason] }>()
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
        router.on('workerclose', () => {
          if (!worker.died) return removeRoom(room, 'shutdown')
          if (rooms.get(roomId) === room) console.warn(`room ${roomId} closed: its worker died`)
          removeRoom(room, 'worker_died')
        })
        return room
      })
      .finally(() => creating.delete(roomId))
    creating.set(roomId, pending)
  }
  return pending
}

export function removeRoom(room: Room, reason: RoomCloseReason) {
  if (rooms.get(room.id) !== room) return
  rooms.delete(room.id)
  room.close(reason === 'worker_died' ? 'server_error' : 'room_closed')
  roomEvents.emit('closed', room, reason)
}

export function closeAllRooms(reason: RoomCloseReason) {
  for (const room of [...rooms.values()]) removeRoom(room, reason)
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
          removeRoom(room, 'idle')
        }
      }
    },
    Math.min(30_000, idleMs / 2),
  )
  timer.unref()
  return () => clearInterval(timer)
}
