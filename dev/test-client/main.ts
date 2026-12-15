import { Device, type types } from 'mediasoup-client'

const wsUrl = new URLSearchParams(location.search).get('ws') ?? 'ws://127.0.0.1:4443'

const startButton = document.querySelector<HTMLButtonElement>('#start')!
const listenButton = document.querySelector<HTMLButtonElement>('#listen')!
const producerIdInput = document.querySelector<HTMLInputElement>('#producer-id')!
const remoteAudio = document.querySelector<HTMLAudioElement>('#remote-audio')!
const logBox = document.querySelector<HTMLPreElement>('#log')!

function log(text: string) {
  logBox.textContent += `${new Date().toLocaleTimeString()}  ${text}\n`
}

type Response = { id: number | null; ok: true; data: unknown } | { id: number | null; ok: false; error: string }

const ws = new WebSocket(wsUrl)
let nextId = 1
const pending = new Map<number, { resolve: (data: unknown) => void; reject: (err: Error) => void }>()

ws.addEventListener('open', () => {
  log(`connected to ${wsUrl}`)
  startButton.disabled = false
  listenButton.disabled = false
})

ws.addEventListener('close', (event) => {
  log(`socket closed (code ${event.code})`)
  startButton.disabled = true
  listenButton.disabled = true
  for (const waiting of pending.values()) waiting.reject(new Error('socket closed'))
  pending.clear()
})

ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data as string) as Response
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

let devicePromise: Promise<Device> | null = null

function getDevice(): Promise<Device> {
  devicePromise ??= (async () => {
    const device = await Device.factory()
    log(`device handler: ${device.handlerName}`)
    const routerRtpCapabilities = await request<types.RtpCapabilities>('getRouterRtpCapabilities')
    await device.load({ routerRtpCapabilities })
    log(`device loaded, can produce audio: ${device.canProduce('audio')}`)
    return device
  })().catch((err: unknown) => {
    devicePromise = null
    throw err
  })
  return devicePromise
}

function onConnect(transport: types.Transport) {
  transport.on('connect', ({ dtlsParameters }, callback, errback) => {
    log(`event: connect (${transport.direction})`)
    request('connectWebRtcTransport', { transportId: transport.id, dtlsParameters })
      .then(() => callback())
      .catch(errback)
  })
  transport.on('connectionstatechange', (state) => log(`${transport.direction} transport state: ${state}`))
}

async function startMic() {
  const device = await getDevice()

  const params = await request<types.TransportOptions>('createWebRtcTransport', { direction: 'send' })
  const sendTransport = device.createSendTransport(params)
  log(`send transport created: ${sendTransport.id}`)
  onConnect(sendTransport)

  sendTransport.on('produce', ({ kind, rtpParameters }, callback, errback) => {
    log(`event: produce (${kind})`)
    request<{ id: string }>('produce', { transportId: sendTransport.id, kind, rtpParameters })
      .then(({ id }) => callback({ id }))
      .catch(errback)
  })

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const track = stream.getAudioTracks()[0]
  if (!track) throw new Error('No microphone found')
  log(`microphone: ${track.label}`)

  const producer = await sendTransport.produce({ track })
  log(`producing, producer id: ${producer.id}`)
}

let recvTransport: types.Transport | null = null

async function listen(producerId: string) {
  const device = await getDevice()

  if (!recvTransport) {
    const params = await request<types.TransportOptions>('createWebRtcTransport', { direction: 'recv' })
    recvTransport = device.createRecvTransport(params)
    log(`recv transport created: ${recvTransport.id}`)
    onConnect(recvTransport)
  }

  const consumerParams = await request<types.ConsumerOptions>('consume', {
    transportId: recvTransport.id,
    producerId,
    rtpCapabilities: device.recvRtpCapabilities,
  })
  const consumer = await recvTransport.consume(consumerParams)
  log(`consumer created: ${consumer.id} (paused on server)`)

  await request('resumeConsumer', { consumerId: consumer.id })
  log('consumer resumed, audio should play')

  remoteAudio.srcObject = new MediaStream([consumer.track])
  await remoteAudio.play()
}

function showError(err: unknown) {
  log(`error: ${err instanceof Error ? err.message : String(err)}`)
}

startButton.addEventListener('click', () => {
  startButton.disabled = true
  startMic().catch((err: unknown) => {
    showError(err)
    startButton.disabled = false
  })
})

listenButton.addEventListener('click', () => {
  const producerId = producerIdInput.value.trim()
  if (!producerId) return log('paste a producer id first')
  listenButton.disabled = true
  listen(producerId)
    .catch(showError)
    .finally(() => (listenButton.disabled = false))
})
