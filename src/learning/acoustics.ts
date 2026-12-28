// 16 kHz, 25 ms windows, 10 ms hop. Tables contain constants only.
const FRAME = 400
const HOP = 160
const FFT = 512
const BANDS = 24
const PARTS = 3
export const DIMENSIONS = BANDS * PARTS

const hann = Float64Array.from(
  { length: FRAME },
  (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)),
)
const cosine = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT))
const sine = Float64Array.from({ length: FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT))

// Each mel triangle spans two adjacent intervals. Normalize by bandwidth.
const edges = Array.from({ length: BANDS + 2 }, (_, i) => {
  const hz = 780 * ((7600 + 700) / 780) ** (i / (BANDS + 1)) - 700
  return (hz * FFT) / 16_000
})
const filters = Array.from({ length: BANDS }, (_, i) => {
  const left = edges[i],
    middle = edges[i + 1],
    right = edges[i + 2]
  const start = Math.ceil(left)
  const weights = Array.from({ length: Math.ceil(right) - start }, (_, j) =>
    Math.min((start + j - left) / (middle - left), (right - start - j) / (right - middle)),
  )
  const total = weights.reduce((sum, w) => sum + w, 0)
  return { start, weights: weights.map((w) => w / total) }
})

/** In-place radix-2 FFT. The first half of real is replaced by the power spectrum. */
function spectrum(real: Float64Array, imag: Float64Array) {
  imag.fill(0)
  for (let i = 1, j = 0; i < FFT; i++) {
    let bit = FFT >> 1
    while (j & bit) {
      j ^= bit
      bit >>= 1
    }
    j ^= bit
    if (i < j) {
      const tmp = real[i]
      real[i] = real[j]
      real[j] = tmp
    }
  }
  for (let size = 2; size <= FFT; size *= 2) {
    const half = size / 2
    for (let base = 0; base < FFT; base += size) {
      for (let j = 0; j < half; j++) {
        const k = j * (FFT / size)
        const a = base + j
        const b = a + half
        const re = cosine[k] * real[b] - sine[k] * imag[b]
        const im = sine[k] * real[b] + cosine[k] * imag[b]
        real[b] = real[a] - re
        imag[b] = imag[a] - im
        real[a] += re
        imag[a] += im
      }
    }
  }
  for (let i = 0; i <= FFT / 2; i++) real[i] = real[i] ** 2 + imag[i] ** 2
}

export interface Features {
  vector: number[]
  voicedMs: number
}

/** Reject unusable spans. Measure signal variance so DC offsets don't count as speech. */
export function activeFrames(pcm: Float32Array) {
  const energy: number[] = []
  let peak = 0
  let clipped = 0
  for (let offset = 0; offset + FRAME <= pcm.length; offset += HOP) {
    let sum = 0
    let squares = 0
    for (let i = offset; i < offset + FRAME; i++) {
      const x = pcm[i]
      if (Math.abs(x) >= 0.999) clipped++
      sum += x
      squares += x * x
    }
    const power = squares / FRAME - (sum / FRAME) ** 2
    peak = Math.max(peak, power)
    energy.push(power)
  }
  if (!Number.isFinite(peak) || clipped > energy.length * FRAME * 0.05) return []
  const floor = Math.max(0.0015 ** 2, peak * 0.003)
  const active: number[] = []
  for (let i = 0; i < energy.length; i++) if (energy[i] >= floor) active.push(i * HOP)
  return active
}

/** A gain-normalized log-mel contour, pooled in temporal thirds to preserve sound order. */
export function features(pcm: Float32Array, signal?: AbortSignal): Features | undefined {
  const active = activeFrames(pcm)
  if (active.length < 6) return
  const real = new Float64Array(FFT)
  const imag = new Float64Array(FFT)
  const mel = new Float64Array(BANDS)
  const vector = Array<number>(DIMENSIONS).fill(0)
  // Sample an equal number of frames in each third, even for long phrases.
  const count = Math.min(48, active.length - (active.length % PARTS))
  for (let frame = 0; frame < count; frame++) {
    signal?.throwIfAborted()
    const start = active[Math.floor(((frame + 0.5) * active.length) / count)]
    real.fill(0)
    for (let i = 0; i < FRAME; i++) {
      const t = start + i
      real[i] = (pcm[t] - 0.96 * (pcm[t - 1] ?? pcm[t])) * hann[i]
    }
    spectrum(real, imag)
    let max = 0
    for (let b = 0; b < BANDS; b++) {
      const { start, weights } = filters[b]
      let sum = 0
      for (let i = 0; i < weights.length; i++) sum += real[start + i] * weights[i]
      mel[b] = sum
      max = Math.max(max, sum)
    }
    if (!max) continue
    let mean = 0
    for (let b = 0; b < BANDS; b++) {
      mel[b] = Math.log1p((1_000 * mel[b]) / max)
      mean += mel[b] / BANDS
    }
    const base = Math.floor((frame * PARTS) / count) * BANDS
    for (let b = 0; b < BANDS; b++) vector[base + b] += mel[b] - mean
  }
  const norm = Math.hypot(...vector)
  if (norm < 1e-6) return
  return { vector: vector.map((v) => v / norm), voicedMs: active.length * 10 }
}
