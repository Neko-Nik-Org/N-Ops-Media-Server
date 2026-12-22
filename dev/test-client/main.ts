import { Device, type types } from 'mediasoup-client'

const wsUrl = new URLSearchParams(location.search).get('ws') ?? 'ws://127.0.0.1:4443'

const joinButton = document.querySelector<HTMLButtonElement>('#join')!
const leaveButton = document.querySelector<HTMLButtonElement>('#leave')!
const roomIdInput = document.querySelector<HTMLInputElement>('#room-id')!
const userIdInput = document.querySelector<HTMLInputElement>('#user-id')!
const peerList = document.querySelector<HTMLUListElement>('#peers')!
const logBox = document.querySelector<HTMLPreElement>('#log')!

userIdInput.value = `user-${Math.random().toString(36).slice(2, 6)}`

function log(text: string) {
  logBox.textContent += `${new Date().toLocaleTimeString()}  ${text}\n`
}

type Response = { id: number | null; ok: true; data: unknown } | { id: number | null; ok: false; error: string }
type Notification =
  | { method: 'peerJoined'; data: { peerId: string } }
  | { method: 'peerLeft'; data: { peerId: string } }
  | { method: 'newProducer'; data: { peerId: string; producerId: string } }
  | { method: 'consumerClosed'; data: { consumerId: string } }
type JoinReply = {
  routerRtpCapabilities: types.RtpCapabilities
  peers: { id: string; producerIds: string[] }[]
}

const ws = new WebSocket(wsUrl)
let nextId = 1
const pending = new Map<number, { resolve: (data: unknown) => void; reject: (err: Error) => void }>()

ws.addEventListener('open', () => {
  log(`connected to ${wsUrl}`)
  joinButton.disabled = false
})

ws.addEventListener('close', (event) => {
  log(event.code === 4001 ? 'removed from the room by the server' : `socket closed (code ${event.code})`)
  joinButton.disabled = true
  leaveButton.disabled = true
  for (const waiting of pending.values()) waiting.reject(new Error('socket closed'))
  pending.clear()
})

ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data as string) as Response | Notification
  if (!('id' in msg)) {
    handleNotification(msg)
    return
  }
  if (msg.id === null) {
    log(`server error without id: ${msg.ok ? '' : msg.error}`)
    return
  }
  const waiting = pending.get(msg.id)
  if (!waiting) return
  pending.delete(msg.id)
  if (msg.ok) waiting.resolve(msg.data)
  else waiting.reject(new Error(msg.error))
})

function request<T>(method: string, data?: unknown): Promise<T> {
  const id = nextId++
  ws.send(JSON.stringify({ id, method, data }))
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (data: unknown) => void, reject })
  })
}

let myId = ''
let device: Device | null = null
let recvTransport: types.Transport | null = null
const waitingProducers: { peerId: string; producerId: string }[] = []
const consumers = new Map<string, { consumer: types.Consumer; peerId: string; audio: HTMLAudioElement }>()
const peerItems = new Map<string, HTMLLIElement>()

function addPeer(peerId: string) {
  if (peerItems.has(peerId)) return
  const item = document.createElement('li')
  item.textContent = peerId === myId ? `${peerId} (you)` : peerId
  peerList.append(item)
  peerItems.set(peerId, item)
}

function removePeer(peerId: string) {
  for (const [consumerId, entry] of consumers) {
    if (entry.peerId === peerId) closeConsumer(consumerId)
  }
  peerItems.get(peerId)?.remove()
  peerItems.delete(peerId)
}

function closeConsumer(consumerId: string) {
  const entry = consumers.get(consumerId)
  if (!entry) return
  entry.consumer.close()
  entry.audio.remove()
  consumers.delete(consumerId)
  log(`stopped hearing ${entry.peerId}`)
}

function handleNotification(msg: Notification) {
  switch (msg.method) {
    case 'peerJoined':
      log(`${msg.data.peerId} joined`)
      addPeer(msg.data.peerId)
      break
    case 'peerLeft':
      log(`${msg.data.peerId} left`)
      removePeer(msg.data.peerId)
      break
    case 'newProducer':
      log(`${msg.data.peerId} started producing`)
      if (recvTransport) consume(msg.data.peerId, msg.data.producerId).catch(showError)
      else waitingProducers.push(msg.data)
      break
    case 'consumerClosed':
      closeConsumer(msg.data.consumerId)
      break
  }
}

function onConnect(transport: types.Transport) {
  transport.on('connect', ({ dtlsParameters }, callback, errback) => {
    request('connectWebRtcTransport', { transportId: transport.id, dtlsParameters })
      .then(() => callback())
      .catch(errback)
  })
  transport.on('connectionstatechange', (state) => log(`${transport.direction} transport: ${state}`))
}

async function consume(peerId: string, producerId: string) {
  if (!device || !recvTransport) return
  const params = await request<types.ConsumerOptions>('consume', {
    transportId: recvTransport.id,
    producerId,
    rtpCapabilities: device.recvRtpCapabilities,
  })
  const consumer = await recvTransport.consume(params)
  await request('resumeConsumer', { consumerId: consumer.id })

  const audio = document.createElement('audio')
  audio.autoplay = true
  audio.controls = true
  audio.srcObject = new MediaStream([consumer.track])
  peerItems.get(peerId)?.append(audio)
  consumers.set(consumer.id, { consumer, peerId, audio })
  log(`hearing ${peerId}`)
}

async function join(roomId: string, userId: string) {
  const reply = await request<JoinReply>('join', { roomId, userId })
  myId = userId
  log(`joined ${roomId} as ${userId}, ${reply.peers.length} already here`)
  addPeer(userId)
  for (const peer of reply.peers) addPeer(peer.id)

  device = await Device.factory()
  await device.load({ routerRtpCapabilities: reply.routerRtpCapabilities })

  const recvParams = await request<types.TransportOptions>('createWebRtcTransport', { direction: 'recv' })
  recvTransport = device.createRecvTransport(recvParams)
  onConnect(recvTransport)

  for (const peer of reply.peers) {
    for (const producerId of peer.producerIds) waitingProducers.push({ peerId: peer.id, producerId })
  }
  for (const { peerId, producerId } of waitingProducers.splice(0)) {
    consume(peerId, producerId).catch(showError)
  }

  const sendParams = await request<types.TransportOptions>('createWebRtcTransport', { direction: 'send' })
  const sendTransport = device.createSendTransport(sendParams)
  onConnect(sendTransport)
  sendTransport.on('produce', ({ kind, rtpParameters }, callback, errback) => {
    request<{ id: string }>('produce', { transportId: sendTransport.id, kind, rtpParameters })
      .then(({ id }) => callback({ id }))
      .catch(errback)
  })

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const track = stream.getAudioTracks()[0]
  if (!track) throw new Error('No microphone found')
  await sendTransport.produce({ track })
  log(`microphone on: ${track.label}`)
}

function showError(err: unknown) {
  log(`error: ${err instanceof Error ? err.message : String(err)}`)
}

joinButton.addEventListener('click', () => {
  const roomId = roomIdInput.value.trim()
  const userId = userIdInput.value.trim()
  if (!roomId || !userId) return log('room id and name are required')
  joinButton.disabled = true
  roomIdInput.disabled = true
  userIdInput.disabled = true
  join(roomId, userId)
    .then(() => (leaveButton.disabled = false))
    .catch((err: unknown) => {
      showError(err)
      leaveButton.disabled = false
    })
})

leaveButton.addEventListener('click', () => location.reload())
