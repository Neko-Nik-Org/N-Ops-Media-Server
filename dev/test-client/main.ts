import { Device, type types } from 'mediasoup-client'

const wsUrl = new URLSearchParams(location.search).get('ws') ?? 'ws://127.0.0.1:4443'

const startButton = document.querySelector<HTMLButtonElement>('#start')!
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
})

ws.addEventListener('close', (event) => {
  log(`socket closed (code ${event.code})`)
  startButton.disabled = true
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

async function startMic() {
  const device = await Device.factory()
  log(`device handler: ${device.handlerName}`)

  const routerRtpCapabilities = await request<types.RtpCapabilities>('getRouterRtpCapabilities')
  await device.load({ routerRtpCapabilities })
  log(`device loaded, can produce audio: ${device.canProduce('audio')}`)

  const params = await request<types.TransportOptions>('createWebRtcTransport', { direction: 'send' })
  const sendTransport = device.createSendTransport(params)
  log(`send transport created: ${sendTransport.id}`)

  sendTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
    log('event: connect')
    request('connectWebRtcTransport', { transportId: sendTransport.id, dtlsParameters })
      .then(() => callback())
      .catch(errback)
  })

  sendTransport.on('produce', ({ kind, rtpParameters }, callback, errback) => {
    log(`event: produce (${kind})`)
    request<{ id: string }>('produce', { transportId: sendTransport.id, kind, rtpParameters })
      .then(({ id }) => callback({ id }))
      .catch(errback)
  })

  sendTransport.on('connectionstatechange', (state) => log(`transport state: ${state}`))

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const track = stream.getAudioTracks()[0]
  if (!track) throw new Error('No microphone found')
  log(`microphone: ${track.label}`)

  const producer = await sendTransport.produce({ track })
  log(`producing, producer id: ${producer.id}`)
}

startButton.addEventListener('click', () => {
  startButton.disabled = true
  startMic().catch((err: unknown) => {
    log(`error: ${err instanceof Error ? err.message : String(err)}`)
    startButton.disabled = false
  })
})
