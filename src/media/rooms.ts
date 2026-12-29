import { Room } from './room.js'
import { EventEmitter } from 'node:events'
import { pickWorker } from './workers.js'
import { mediaCodecs } from './codecs.js'

export type RoomCloseReason = 'api' | 'host' | 'idle' | 'time_limit' | 'worker_died' | 'shutdown'
export type RoomOptions = { maxPeers: number; maxDurationMs: number }

export class TooManyRoomsError extends Error {}

const rooms = new Map<string, Room>()
export const roomEvents = new EventEmitter<{ closed: [room: Room, reason: RoomCloseReason] }>()
const creating = new Map<string, Promise<Room>>()
const endTimers = new WeakMap<Room, NodeJS.Timeout>()

export async function getOrCreateRoom(roomId: string, options: RoomOptions, maxRooms: number) {
  const existing = rooms.get(roomId)
  if (existing) return existing

  let pending = creating.get(roomId)

  if (!pending) {
    if (rooms.size + creating.size >= maxRooms) throw new TooManyRoomsError()
    const worker = pickWorker()
    pending = worker
      .createRouter({ mediaCodecs })
      .then(async (router) => {
        const speakerObserver = await router.createActiveSpeakerObserver({ interval: 300 })
        const endsAt = options.maxDurationMs > 0 ? Date.now() + options.maxDurationMs : null
        const room = new Room(roomId, router, speakerObserver, worker.appData.webRtcServer, options.maxPeers, endsAt)
        rooms.set(roomId, room)
        if (endsAt !== null) {
          const timer = setTimeout(() => {
            console.info(`closing room ${roomId}: time limit reached`)
            removeRoom(room, 'time_limit')
          }, options.maxDurationMs)
          timer.unref()
          endTimers.set(room, timer)
        }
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
  clearTimeout(endTimers.get(room))
  room.close(reason === 'worker_died' ? 'server_error' : reason === 'shutdown' ? 'shutdown' : 'room_closed')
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
