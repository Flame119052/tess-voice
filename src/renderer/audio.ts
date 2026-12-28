import type { Preferences } from '../shared/preferences.js'

export interface Microphone {
  stop(): Promise<void>
  discard(): void
}

export async function openMicrophone(
  settings: Pick<Preferences, 'microphone' | 'noiseSuppression'>,
  signal: AbortSignal,
  onSamples: (audio: Float32Array) => void,
  lost: (reason: string) => void,
): Promise<Microphone> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: false,
    audio: {
      ...(settings.microphone ? { deviceId: { exact: settings.microphone } } : {}),
      channelCount: 1,
      noiseSuppression: settings.noiseSuppression,
      echoCancellation: false,
      autoGainControl: true,
    },
  })
  const tracks = stream.getTracks()
  let ctx: AudioContext | undefined
  let node: AudioWorkletNode | undefined
  let stopping = false
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const flushed = Promise.withResolvers<void>()

  function stopDevice() {
    stopping = true
    for (const track of tracks) {
      track.onended = track.onmute = null
      track.stop()
    }
  }

  function discard() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    signal.removeEventListener('abort', discard)
    if (!stopping) stopDevice()
    if (node) {
      node.port.close()
      node.disconnect()
    }
    if (ctx) void ctx.close().catch(() => {})
    flushed.resolve()
  }

  function stop() {
    if (stopping) return flushed.promise
    stopDevice()
    // Close the microphone before waiting for a final worklet packet, even on a suspended device.
    timer = setTimeout(discard, 100)
    node?.port.postMessage('flush')
    return flushed.promise
  }

  function interrupted() {
    if (stopping || signal.aborted) return
    discard()
    lost('Microphone disconnected or access was interrupted. Check the input and try again.')
  }

  try {
    signal.throwIfAborted()
    signal.addEventListener('abort', discard, { once: true })
    if (!stream.active || !tracks.length) throw new Error('No microphone input available.')
    for (const track of tracks) track.onended = track.onmute = interrupted
    ctx = new AudioContext({ sampleRate: 16000 })
    await ctx.audioWorklet.addModule('./recorder.js')
    signal.throwIfAborted()
    if (closed) throw new Error('Input closed.')
    const source = ctx.createMediaStreamSource(stream)
    node = new AudioWorkletNode(ctx, 'microphone-input', {
      channelCount: 1,
      channelCountMode: 'explicit',
    })
    node.onprocessorerror = interrupted
    node.port.onmessage = ({ data }: { data: Float32Array | null }) => {
      if (closed) return
      if (data === null) discard()
      else onSamples(data)
    }
    const silent = ctx.createGain()
    silent.gain.value = 0
    source.connect(node).connect(silent).connect(ctx.destination)
    await ctx.resume()
    signal.throwIfAborted()
    if (closed) throw new Error('Input closed.')
    return { stop, discard }
  } catch (error) {
    discard()
    throw error
  }
}

export async function decodeFile(file: File, signal: AbortSignal) {
  if (!file.size || file.size > 256 * 1024 * 1024)
    throw new Error('Select an audio or video file up to 256 MB.')
  const context = new OfflineAudioContext(1, 1, 16000)
  const data = await file.arrayBuffer()
  signal.throwIfAborted()
  const buffer = await context.decodeAudioData(data).catch(() => {
    throw new Error('Couldn’t read this file. Try a WAV, MP3, M4A or WebM recording.')
  })
  signal.throwIfAborted()
  if (buffer.duration > 3600 || !buffer.length)
    throw new Error('Select a recording up to one hour long.')
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0)
  const mono = new Float32Array(buffer.length)
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel)
    for (let i = 0; i < mono.length; i++) mono[i] += samples[i] / buffer.numberOfChannels
  }
  return mono
}

export function level(pcm: Float32Array) {
  let total = 0
  for (let i = 0; i < pcm.length; i++) total += pcm[i] * pcm[i]
  return Math.min(1, Math.sqrt(total / (pcm.length || 1)) * 2.7)
}

export function chime(start: boolean) {
  const ctx = new AudioContext()
  const oscillator = ctx.createOscillator()
  const gain = ctx.createGain()
  const t = ctx.currentTime
  oscillator.frequency.value = start ? 620 : 850
  oscillator.frequency.exponentialRampToValueAtTime(start ? 950 : 560, t + 0.07)
  gain.gain.value = 0.0001
  gain.gain.exponentialRampToValueAtTime(0.055, t + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.11)
  oscillator.connect(gain).connect(ctx.destination)
  oscillator.onended = () => {
    void ctx.close()
  }
  oscillator.start()
  oscillator.stop(t + 0.13)
}
