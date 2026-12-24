import { Device, type types } from 'mediasoup-client'

const urlParams = new URLSearchParams(location.search)
const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1'
const wsUrl = urlParams.get('ws') ?? (isLocal ? 'ws://127.0.0.1:4443' : `wss://${location.host}/ws`)
const iceParam = urlParams.get('ice')
const iceServers: RTCIceServer[] = iceParam
  ? (JSON.parse(atob(iceParam.replace(/-/g, '+').replace(/_/g, '/'))) as RTCIceServer[])
  : []
const iceTransportPolicy: RTCIceTransportPolicy = urlParams.get('relay') === '1' ? 'relay' : 'all'

const joinButton = document.querySelector<HTMLButtonElement>('#join')!
const leaveButton = document.querySelector<HTMLButtonElement>('#leave')!
const restartIceButton = document.querySelector<HTMLButtonElement>('#restart-ice')!
const muteButton = document.querySelector<HTMLButtonElement>('#mute')!
const tokenInput = document.querySelector<HTMLInputElement>('#token')!
const peerList = document.querySelector<HTMLUListElement>('#peers')!
const logBox = document.querySelector<HTMLPreElement>('#log')!

tokenInput.value = urlParams.get('token') ?? ''
if (iceServers.length > 0) log(`TURN servers from link${iceTransportPolicy === 'relay' ? ', relay only' : ''}`)

function log(text: string) {
  logBox.textContent += `${new Date().toLocaleTimeString()}  ${text}\n`
}

type Response = { id: number | null; ok: true; data: unknown } | { id: number | null; ok: false; error: string }
type Notification =
  | { method: 'peerJoined'; data: { peerId: string } }
  | { method: 'peerLeft'; data: { peerId: string } }
  | { method: 'newProducer'; data: { peerId: string; producerId: string } }
  | { method: 'consumerClosed'; data: { consumerId: string } }
  | { method: 'peerMuted'; data: { peerId: string; muted: boolean } }
  | { method: 'activeSpeaker'; data: { peerId: string } }
type JoinReply = {
  peerId: string
  roomId: string
  routerRtpCapabilities: types.RtpCapabilities
  activeSpeakerId: string | null
  peers: { id: string; producerIds: string[]; muted: boolean }[]
}

let ws: WebSocket | null = null
let nextId = 1
const pending = new Map<number, { resolve: (data: unknown) => void; reject: (err: Error) => void }>()

function connect(): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl)
    ws = socket
    socket.addEventListener('open', () => {
      log(`connected to ${wsUrl}`)
      resolve()
    })
    socket.addEventListener('close', (event) => {
      const reasons: Record<number, string> = {
        4001: 'removed from the room by the server',
        4002: 'join timeout',
        4003: 'rate limited',
      }
      log(reasons[event.code] ?? `socket closed (code ${event.code})`)
      leaveButton.disabled = true
      for (const waiting of pending.values()) waiting.reject(new Error('socket closed'))
      pending.clear()
      reject(new Error('cannot connect'))
    })
    socket.addEventListener('message', (event) => {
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
  })
}

function request<T>(method: string, data?: unknown): Promise<T> {
  if (!ws) return Promise.reject(new Error('not connected'))
  const id = nextId++
  ws.send(JSON.stringify({ id, method, data }))
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (data: unknown) => void, reject })
  })
}

let myId = ''
let device: Device | null = null
let recvTransport: types.Transport | null = null
const transports: types.Transport[] = []
let producer: types.Producer | null = null
const restarting = new Set<string>()
const waitingProducers: { peerId: string; producerId: string }[] = []
const consumers = new Map<string, { consumer: types.Consumer; peerId: string; audio: HTMLAudioElement }>()
const peerItems = new Map<string, HTMLLIElement>()

function addPeer(peerId: string) {
  if (peerItems.has(peerId)) return
  const item = document.createElement('li')
  const name = document.createElement('span')
  name.textContent = peerId === myId ? `${peerId} (you)` : peerId
  const mutedMark = document.createElement('span')
  mutedMark.className = 'muted-mark'
  const speakingMark = document.createElement('span')
  speakingMark.className = 'speaking-mark'
  item.append(speakingMark, name, mutedMark, ' ')
  peerList.append(item)
  peerItems.set(peerId, item)
}

function showActiveSpeaker(peerId: string | null) {
  for (const [id, item] of peerItems) {
    const mark = item.querySelector('.speaking-mark')
    if (mark) mark.textContent = id === peerId ? '🟢 ' : ''
    item.style.fontWeight = id === peerId ? 'bold' : ''
  }
}

function showMuted(peerId: string, muted: boolean) {
  const mark = peerItems.get(peerId)?.querySelector('.muted-mark')
  if (mark) mark.textContent = muted ? ' 🔇' : ''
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
    case 'activeSpeaker':
      showActiveSpeaker(msg.data.peerId)
      break
    case 'peerMuted':
      log(`${msg.data.peerId} ${msg.data.muted ? 'muted' : 'unmuted'}`)
      showMuted(msg.data.peerId, msg.data.muted)
      break
  }
}

function onConnect(transport: types.Transport) {
  transport.on('connect', ({ dtlsParameters }, callback, errback) => {
    request('connectWebRtcTransport', { transportId: transport.id, dtlsParameters })
      .then(() => callback())
      .catch(errback)
  })
  transports.push(transport)
  transport.on('connectionstatechange', (state) => {
    log(`${transport.direction} transport: ${state}`)
    if (state === 'connected') logPath(transport).catch(showError)
    if (state === 'failed') restartIce(transport).catch(showError)
    if (state === 'disconnected') {
      setTimeout(() => {
        if (transport.connectionState === 'disconnected') restartIce(transport).catch(showError)
      }, 3000)
    }
  })
}

async function restartIce(transport: types.Transport) {
  if (transport.closed || restarting.has(transport.id)) return
  restarting.add(transport.id)
  try {
    log(`${transport.direction} ice restart`)
    const { iceParameters } = await request<{ iceParameters: types.IceParameters }>('restartIce', {
      transportId: transport.id,
    })
    await transport.restartIce({ iceParameters })
  } finally {
    restarting.delete(transport.id)
  }
}

async function logPath(transport: types.Transport) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const stats = await transport.getStats()
    const all = [...stats.values()] as Record<string, unknown>[]
    const selectedId = all.find((s) => s.type === 'transport')?.selectedCandidatePairId
    const pair =
      all.find((s) => s.id === selectedId) ??
      all.find((s) => s.type === 'candidate-pair' && s.state === 'succeeded' && s.nominated)
    const local = all.find((s) => s.id === pair?.localCandidateId)
    const remote = all.find((s) => s.id === pair?.remoteCandidateId)
    if (local && remote) {
      const via = local.candidateType === 'relay' ? ` via TURN ${String(local.address)} (${String(local.relayProtocol)})` : ''
      log(
        `${transport.direction} path: ${String(local.candidateType)} ${String(local.protocol)}${via} -> SFU ${String(remote.address)}:${String(remote.port)}`,
      )
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  log(`${transport.direction} path: unknown (no selected candidate pair in stats)`)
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

async function join(token: string) {
  const reply = await request<JoinReply>('join', { token })
  myId = reply.peerId
  log(`joined ${reply.roomId} as ${reply.peerId}, ${reply.peers.length} already here`)
  addPeer(reply.peerId)
  for (const peer of reply.peers) {
    addPeer(peer.id)
    showMuted(peer.id, peer.muted)
  }
  showActiveSpeaker(reply.activeSpeakerId)

  device = await Device.factory()
  await device.load({ routerRtpCapabilities: reply.routerRtpCapabilities })

  const recvParams = await request<types.TransportOptions>('createWebRtcTransport', { direction: 'recv' })
  recvTransport = device.createRecvTransport({ ...recvParams, iceServers, iceTransportPolicy })
  onConnect(recvTransport)

  for (const peer of reply.peers) {
    for (const producerId of peer.producerIds) waitingProducers.push({ peerId: peer.id, producerId })
  }
  for (const { peerId, producerId } of waitingProducers.splice(0)) {
    consume(peerId, producerId).catch(showError)
  }

  const sendParams = await request<types.TransportOptions>('createWebRtcTransport', { direction: 'send' })
  const sendTransport = device.createSendTransport({ ...sendParams, iceServers, iceTransportPolicy })
  onConnect(sendTransport)
  sendTransport.on('produce', ({ kind, rtpParameters }, callback, errback) => {
    request<{ id: string }>('produce', { transportId: sendTransport.id, kind, rtpParameters })
      .then(({ id }) => callback({ id }))
      .catch(errback)
  })

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const track = stream.getAudioTracks()[0]
  if (!track) throw new Error('No microphone found')
  producer = await sendTransport.produce({ track })
  muteButton.disabled = false
  log(`microphone on: ${track.label}`)
}

function showError(err: unknown) {
  log(`error: ${err instanceof Error ? err.message : String(err)}`)
}

joinButton.addEventListener('click', () => {
  const token = tokenInput.value.trim()
  if (!token) return log('a join token is required')
  joinButton.disabled = true
  tokenInput.disabled = true
  connect()
    .then(() => join(token))
    .then(() => {
      leaveButton.disabled = false
      restartIceButton.disabled = false
    })
    .catch((err: unknown) => {
      showError(err)
      leaveButton.disabled = false
    })
})

leaveButton.addEventListener('click', () => location.reload())

async function setMuted(muted: boolean) {
  if (!producer) return
  if (muted) producer.pause()
  await request('setMuted', { muted })
  if (!muted) producer.resume()
  muteButton.textContent = muted ? 'Unmute' : 'Mute'
  showMuted(myId, muted)
  log(muted ? 'you muted' : 'you unmuted')
}

muteButton.addEventListener('click', () => {
  muteButton.disabled = true
  setMuted(!producer?.paused)
    .catch(showError)
    .finally(() => (muteButton.disabled = false))
})

restartIceButton.addEventListener('click', () => {
  for (const transport of transports) restartIce(transport).catch(showError)
})
