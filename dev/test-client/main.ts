import { Device, type types } from 'mediasoup-client'

type Source = 'mic' | 'camera' | 'screen' | 'screen-audio'
type Role = 'host' | 'participant'
type PeerInfo = { peerId: string; name: string; role: Role }
type ProducerInfo = { producerId: string; kind: 'audio' | 'video'; source: Source; paused: boolean }
type Response = { id: number | null; ok: true; data: unknown } | { id: number | null; ok: false; error: string }
type Notification =
  | { method: 'peerJoined'; data: PeerInfo }
  | { method: 'mutedByHost'; data: { producerId: string; source: Source; by: string } }
  | { method: 'peerLeft'; data: { peerId: string } }
  | { method: 'newProducer'; data: ProducerInfo & { peerId: string } }
  | { method: 'producerPaused'; data: { peerId: string; producerId: string; source: Source; paused: boolean } }
  | { method: 'consumerClosed'; data: { consumerId: string } }
  | { method: 'activeSpeaker'; data: { peerId: string } }
  | { method: 'chatMessage'; data: { id: string; peerId: string; text: string; ts: string } }
type JoinReply = {
  peerId: string
  name: string
  role: Role
  roomId: string
  routerRtpCapabilities: types.RtpCapabilities
  activeSpeakerId: string | null
  endsAt: number | null
  peers: { id: string; name: string; role: Role; producers: ProducerInfo[] }[]
}
type ConsumeReply = types.ConsumerOptions & { source: Source; producerPaused: boolean }

const urlParams = new URLSearchParams(location.search)
const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1'
const wsUrl = urlParams.get('ws') ?? (isLocal ? 'ws://127.0.0.1:4443' : `wss://${location.host}/ws`)
const iceParam = urlParams.get('ice')
const iceServers: RTCIceServer[] = iceParam
  ? (JSON.parse(atob(iceParam.replace(/-/g, '+').replace(/_/g, '/'))) as RTCIceServer[])
  : []
const iceTransportPolicy: RTCIceTransportPolicy = urlParams.get('relay') === '1' ? 'relay' : 'all'

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const joinButton = $<HTMLButtonElement>('#join')
const leaveButton = $<HTMLButtonElement>('#leave')
const restartIceButton = $<HTMLButtonElement>('#restart-ice')
const muteButton = $<HTMLButtonElement>('#mute')
const cameraButton = $<HTMLButtonElement>('#camera')
const screenButton = $<HTMLButtonElement>('#screen')
const endButton = $<HTMLButtonElement>('#end')
const banner = $<HTMLDivElement>('#banner')
const tokenInput = $<HTMLInputElement>('#token')
const tilesBox = $<HTMLDivElement>('#tiles')
const logBox = $<HTMLPreElement>('#log')
const chatForm = $<HTMLFormElement>('#chat')
const chatText = $<HTMLInputElement>('#chat-text')
const chatSend = $<HTMLButtonElement>('#chat-send')
const messagesList = $<HTMLUListElement>('#messages')

tokenInput.value = urlParams.get('token') ?? ''
if (iceServers.length > 0) log(`TURN servers from link${iceTransportPolicy === 'relay' ? ', relay only' : ''}`)

function log(text: string) {
  logBox.textContent = `${new Date().toLocaleTimeString()}  ${text}\n${logBox.textContent}`
}

function showError(err: unknown) {
  log(`error: ${err instanceof Error ? err.message : String(err)}`)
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
      for (const waiting of pending.values()) waiting.reject(new Error('socket closed'))
      pending.clear()
      endCall(closeReasons[event.code] ?? `Disconnected (code ${event.code})`)
      reject(new Error('cannot connect'))
    })
    socket.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data as string) as Response | Notification
      if (!('id' in msg)) return handleNotification(msg)
      if (msg.id === null) return log(`server error without id: ${msg.ok ? '' : msg.error}`)
      const waiting = pending.get(msg.id)
      if (!waiting) return
      pending.delete(msg.id)
      if (msg.ok) waiting.resolve(msg.data)
      else waiting.reject(new Error(msg.error))
    })
  })
}

const closeReasons: Record<number, string> = {
  1001: 'The server is restarting. Rejoin with a new link.',
  4001: 'You were removed from the meeting.',
  4002: 'Join took too long. Rejoin with a new link.',
  4003: 'Disconnected for sending too many messages.',
  4005: 'The meeting has ended.',
  4006: 'Server problem. Rejoin with a new link.',
  4007: 'You joined this meeting from another tab or device.',
}

function endCall(message: string) {
  for (const producer of producers.values()) {
    producer.close()
    producer.track?.stop()
  }
  producers.clear()
  for (const { consumer } of consumers.values()) consumer.close()
  consumers.clear()
  for (const transport of transports) transport.close()
  transports.length = 0
  sendTransport = null
  recvTransport = null
  viewer.disconnect()
  visible.clear()
  tilesBox.replaceChildren()
  tiles.clear()
  peerInfos.clear()
  for (const control of [muteButton, cameraButton, screenButton, restartIceButton, chatText, chatSend]) control.disabled = true
  endButton.hidden = true
  leaveButton.textContent = 'Start over'
  leaveButton.disabled = false
  banner.textContent = message
  banner.hidden = false
  log(message)
}

function request<T = unknown>(method: string, data?: unknown): Promise<T> {
  if (!ws) return Promise.reject(new Error('not connected'))
  const id = nextId++
  ws.send(JSON.stringify({ id, method, data }))
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (data: unknown) => void, reject })
  })
}

let myId = ''
let myRole: Role = 'participant'
const peerInfos = new Map<string, PeerInfo>()
let device: Device | null = null
let sendTransport: types.Transport | null = null
let recvTransport: types.Transport | null = null
const transports: types.Transport[] = []
const restarting = new Set<string>()
const producers = new Map<Source, types.Producer>()
const waitingProducers: (ProducerInfo & { peerId: string })[] = []
const consumers = new Map<string, { consumer: types.Consumer; peerId: string; source: Source; element: HTMLMediaElement }>()

type Tile = {
  root: HTMLDivElement
  name: HTMLDivElement
  camera: HTMLVideoElement
  screen: HTMLVideoElement
  media: HTMLDivElement
  controls: HTMLDivElement
}
const tiles = new Map<string, Tile>()
const visible = new Set<Element>()

const viewer = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (entry.isIntersecting) visible.add(entry.target)
    else visible.delete(entry.target)
  }
  syncVideoConsumers()
})
document.addEventListener('visibilitychange', syncVideoConsumers)

function syncVideoConsumers() {
  for (const [consumerId, { consumer, element }] of consumers) {
    if (consumer.kind !== 'video') continue
    const wanted = !document.hidden && visible.has(element)
    if (wanted !== consumer.paused) continue
    if (wanted) consumer.resume()
    else consumer.pause()
    request(wanted ? 'resumeConsumer' : 'pauseConsumer', { consumerId }).catch(showError)
  }
}

function tileFor(peerId: string): Tile {
  const existing = tiles.get(peerId)
  if (existing) return existing
  const root = document.createElement('div')
  root.className = 'tile'
  const name = document.createElement('div')
  name.className = 'name'
  const camera = document.createElement('video')
  const screen = document.createElement('video')
  for (const video of [camera, screen]) {
    video.autoplay = true
    video.playsInline = true
    video.muted = true
    video.hidden = true
  }
  screen.className = 'screen'
  viewer.observe(camera)
  viewer.observe(screen)
  const media = document.createElement('div')
  const controls = document.createElement('div')
  root.append(name, camera, screen, media, controls)
  tilesBox.append(root)
  const tile = { root, name, camera, screen, media, controls }
  tiles.set(peerId, tile)
  renderName(peerId)
  return tile
}

const speaking = { peerId: null as string | null }
const micPaused = new Map<string, boolean>()

function renderName(peerId: string) {
  const tile = tiles.get(peerId)
  if (!tile) return
  const info = peerInfos.get(peerId)
  const you = peerId === myId ? ' (you)' : ''
  const host = info?.role === 'host' ? ' ⭐' : ''
  const mic = micPaused.get(peerId) ? ' 🔇' : ''
  tile.name.textContent = `${speaking.peerId === peerId ? '🟢 ' : ''}${info?.name ?? peerId}${host}${you}${mic}`
  tile.root.classList.toggle('speaking', speaking.peerId === peerId)
}

function addPeer(info: PeerInfo) {
  peerInfos.set(info.peerId, info)
  const tile = tileFor(info.peerId)
  renderName(info.peerId)
  if (myRole !== 'host' || info.peerId === myId || tile.controls.childElementCount > 0) return
  for (const [label, method] of [
    ['Mute', 'mutePeer'],
    ['Kick', 'kickPeer'],
  ] as const) {
    const button = document.createElement('button')
    button.textContent = label
    button.addEventListener('click', () => {
      request(method, { peerId: info.peerId })
        .then(() => log(`${label.toLowerCase()}: ${info.name}`))
        .catch(showError)
    })
    tile.controls.append(button)
  }
}

function removePeer(peerId: string) {
  peerInfos.delete(peerId)
  for (const [consumerId, entry] of consumers) if (entry.peerId === peerId) closeConsumer(consumerId)
  const tile = tiles.get(peerId)
  if (tile) {
    for (const video of [tile.camera, tile.screen]) {
      viewer.unobserve(video)
      visible.delete(video)
    }
    tile.root.remove()
  }
  tiles.delete(peerId)
}

function closeConsumer(consumerId: string) {
  const entry = consumers.get(consumerId)
  if (!entry) return
  entry.consumer.close()
  consumers.delete(consumerId)
  if (entry.element instanceof HTMLVideoElement) {
    entry.element.srcObject = null
    entry.element.hidden = true
    entry.element.parentElement?.querySelector(`[data-consumer="${consumerId}"]`)?.remove()
  } else {
    entry.element.remove()
  }
}

function handleNotification(msg: Notification) {
  switch (msg.method) {
    case 'peerJoined':
      log(`${msg.data.name} joined`)
      addPeer(msg.data)
      break
    case 'mutedByHost': {
      producers.get(msg.data.source)?.pause()
      if (msg.data.source === 'mic') {
        muteButton.textContent = 'Unmute'
        micPaused.set(myId, true)
        renderName(myId)
      }
      log(`${peerInfos.get(msg.data.by)?.name ?? msg.data.by} muted your ${msg.data.source}`)
      break
    }
    case 'peerLeft':
      log(`${msg.data.peerId} left`)
      removePeer(msg.data.peerId)
      break
    case 'newProducer':
      log(`${msg.data.peerId} started ${msg.data.source}`)
      if (recvTransport) consume(msg.data).catch(showError)
      else waitingProducers.push(msg.data)
      break
    case 'producerPaused':
      onProducerPaused(msg.data.peerId, msg.data.source, msg.data.paused)
      break
    case 'consumerClosed':
      closeConsumer(msg.data.consumerId)
      break
    case 'chatMessage':
      showChatMessage(msg.data.peerId, msg.data.text, msg.data.ts)
      break
    case 'activeSpeaker': {
      const previous = speaking.peerId
      speaking.peerId = msg.data.peerId
      if (previous) renderName(previous)
      renderName(msg.data.peerId)
      break
    }
  }
}

function showChatMessage(peerId: string, text: string, ts: string) {
  const item = document.createElement('li')
  const when = document.createElement('span')
  when.className = 'when'
  when.textContent = new Date(ts).toLocaleTimeString()
  const who = document.createElement('span')
  who.className = 'who'
  who.textContent = peerId === myId ? 'you' : peerId
  item.append(when, who, text)
  messagesList.append(item)
  messagesList.scrollTop = messagesList.scrollHeight
}

function onProducerPaused(peerId: string, source: Source, paused: boolean) {
  if (source === 'mic') {
    micPaused.set(peerId, paused)
    renderName(peerId)
  }
  if (source === 'camera') tileFor(peerId).camera.hidden = paused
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
    if (state === 'failed') restartIce(transport).catch(showError)
    if (state === 'disconnected') {
      setTimeout(() => {
        if (transport.connectionState === 'disconnected') restartIce(transport).catch(showError)
      }, 3000)
    }
  })
}

async function restartIce(transport: types.Transport) {
  if (transport.closed || restarting.has(transport.id) || ws?.readyState !== WebSocket.OPEN) return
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

async function consume(info: ProducerInfo & { peerId: string }) {
  if (!device || !recvTransport) return
  const params = await request<ConsumeReply>('consume', {
    transportId: recvTransport.id,
    producerId: info.producerId,
    rtpCapabilities: device.recvRtpCapabilities,
  })
  const consumer = await recvTransport.consume(params)
  const tile = tileFor(info.peerId)
  let element: HTMLMediaElement

  if (consumer.kind === 'audio') {
    element = document.createElement('audio')
    element.autoplay = true
    tile.media.append(element)
  } else {
    element = params.source === 'screen' ? tile.screen : tile.camera
    element.hidden = params.source === 'camera' && params.producerPaused
    if (params.source === 'camera') tile.media.append(qualityPicker(consumer.id))
  }
  element.srcObject = new MediaStream([consumer.track])
  consumers.set(consumer.id, { consumer, peerId: info.peerId, source: params.source, element })
  await request('resumeConsumer', { consumerId: consumer.id })
  syncVideoConsumers()
  if (params.source === 'mic') onProducerPaused(info.peerId, 'mic', params.producerPaused)
}

function qualityPicker(consumerId: string) {
  const select = document.createElement('select')
  select.dataset.consumer = consumerId
  for (const [label, layer] of [
    ['auto (high)', 2],
    ['medium', 1],
    ['low', 0],
  ] as const) {
    const option = document.createElement('option')
    option.textContent = label
    option.value = String(layer)
    select.append(option)
  }
  select.addEventListener('change', () => {
    request('setConsumerPreferredLayers', { consumerId, spatialLayer: Number(select.value) })
      .then(() => log(`camera quality set to ${select.selectedOptions[0]?.textContent}`))
      .catch(showError)
  })
  return select
}

async function produce(source: Source, track: MediaStreamTrack, options: Partial<types.ProducerOptions> = {}) {
  if (!sendTransport) throw new Error('not joined')
  const producer = await sendTransport.produce({ track, appData: { source }, ...options })
  producers.set(source, producer)
  producer.on('trackended', () => stopProducer(source).catch(showError))
  return producer
}

async function stopProducer(source: Source) {
  const producer = producers.get(source)
  if (!producer) return
  producers.delete(source)
  producer.close()
  producer.track?.stop()
  await request('closeProducer', { producerId: producer.id })
  if (source === 'camera') {
    tileFor(myId).camera.hidden = true
    cameraButton.textContent = 'Camera on'
  }
  if (source === 'screen') {
    tileFor(myId).screen.hidden = true
    screenButton.textContent = 'Share screen'
    await stopProducer('screen-audio')
  }
}

async function startMic() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
  const track = stream.getAudioTracks()[0]
  if (!track) throw new Error('No microphone found')
  await produce('mic', track, { codecOptions: { opusDtx: true, opusFec: true }, zeroRtpOnPause: true })
  muteButton.disabled = false
  log(`microphone on: ${track.label}`)
}

async function startCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
  })
  const track = stream.getVideoTracks()[0]
  if (!track) throw new Error('No camera found')
  await produce('camera', track, {
    encodings: [
      { rid: 'r0', scaleResolutionDownBy: 4, maxBitrate: 150_000, scalabilityMode: 'L1T3' },
      { rid: 'r1', scaleResolutionDownBy: 2, maxBitrate: 500_000, scalabilityMode: 'L1T3' },
      { rid: 'r2', scaleResolutionDownBy: 1, maxBitrate: 1_200_000, scalabilityMode: 'L1T3' },
    ],
    codecOptions: { videoGoogleStartBitrate: 1000 },
  })
  const preview = tileFor(myId).camera
  preview.srcObject = new MediaStream([track])
  preview.hidden = false
  cameraButton.textContent = 'Camera off'
  log(`camera on: ${track.label} (3 simulcast layers)`)
}

async function startScreen() {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: true })
  const video = stream.getVideoTracks()[0]
  if (!video) throw new Error('No screen selected')
  video.contentHint = 'detail'
  await produce('screen', video, { encodings: [{ maxBitrate: 2_500_000 }] })
  const audio = stream.getAudioTracks()[0]
  if (audio) await produce('screen-audio', audio)
  const preview = tileFor(myId).screen
  preview.srcObject = new MediaStream([video])
  preview.hidden = false
  screenButton.textContent = 'Stop sharing'
  log(`sharing screen${audio ? ' with audio' : ''}`)
}

async function join(token: string) {
  const reply = await request<JoinReply>('join', { token })
  myId = reply.peerId
  myRole = reply.role
  log(`joined ${reply.roomId} as ${reply.name} (${reply.role}), ${reply.peers.length} already here`)
  addPeer({ peerId: myId, name: reply.name, role: reply.role })
  endButton.hidden = myRole !== 'host'
  for (const peer of reply.peers) {
    addPeer({ peerId: peer.id, name: peer.name, role: peer.role })
    for (const producer of peer.producers) waitingProducers.push({ peerId: peer.id, ...producer })
  }
  if (reply.endsAt) log(`meeting ends at ${new Date(reply.endsAt).toLocaleTimeString()}`)
  speaking.peerId = reply.activeSpeakerId
  if (speaking.peerId) renderName(speaking.peerId)

  device = await Device.factory()
  await device.load({ routerRtpCapabilities: reply.routerRtpCapabilities })

  const recvParams = await request<types.TransportOptions>('createWebRtcTransport', { direction: 'recv' })
  recvTransport = device.createRecvTransport({ ...recvParams, iceServers, iceTransportPolicy })
  onConnect(recvTransport)
  for (const info of waitingProducers.splice(0)) consume(info).catch(showError)

  const sendParams = await request<types.TransportOptions>('createWebRtcTransport', { direction: 'send' })
  const transport = device.createSendTransport({ ...sendParams, iceServers, iceTransportPolicy })
  sendTransport = transport
  onConnect(transport)
  transport.on('produce', ({ kind, rtpParameters, appData }, callback, errback) => {
    request<{ id: string }>('produce', { transportId: transport.id, kind, source: appData.source, rtpParameters })
      .then(({ id }) => callback({ id }))
      .catch(errback)
  })

  cameraButton.disabled = !device.canProduce('video')
  screenButton.disabled = !device.canProduce('video') || !navigator.mediaDevices.getDisplayMedia
  await startMic()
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
      chatText.disabled = false
      chatSend.disabled = false
    })
    .catch((err: unknown) => {
      showError(err)
      leaveButton.disabled = false
    })
})

leaveButton.addEventListener('click', () => location.reload())

restartIceButton.addEventListener('click', () => {
  for (const transport of transports) restartIce(transport).catch(showError)
})

function withButton(button: HTMLButtonElement, action: () => Promise<void>) {
  button.addEventListener('click', () => {
    button.disabled = true
    action()
      .catch(showError)
      .finally(() => (button.disabled = false))
  })
}

withButton(muteButton, async () => {
  const mic = producers.get('mic')
  if (!mic) return
  const pause = !mic.paused
  if (pause) mic.pause()
  await request(pause ? 'pauseProducer' : 'resumeProducer', { producerId: mic.id })
  if (!pause) mic.resume()
  muteButton.textContent = pause ? 'Unmute' : 'Mute'
  micPaused.set(myId, pause)
  renderName(myId)
})

withButton(cameraButton, () => (producers.has('camera') ? stopProducer('camera') : startCamera()))
withButton(screenButton, () => (producers.has('screen') ? stopProducer('screen') : startScreen()))

chatForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const text = chatText.value.trim()
  if (!text) return
  chatSend.disabled = true
  request<{ id: string; ts: string }>('chatMessage', { text })
    .then(({ ts }) => {
      showChatMessage(myId, text, ts)
      chatText.value = ''
    })
    .catch(showError)
    .finally(() => {
      chatSend.disabled = false
      chatText.focus()
    })
})

endButton.addEventListener('click', () => {
  if (!confirm('End the meeting for everyone?')) return
  request('endMeeting').catch(showError)
})

if (urlParams.get('autojoin') === '1' && tokenInput.value) {
  history.replaceState(null, '', location.pathname)
  joinButton.click()
}
