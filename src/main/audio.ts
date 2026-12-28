// Only created for an explicit recording-retention choice. Recognition uses Float32 directly.
export const AUDIO_BLOCK_BYTES = 64_000
type Sink = { write: (index: number, data: Buffer) => void; clear: () => void }
export class WaveRecording {
  private chunks: Buffer[] = []
  private size = 0
  private block?: Buffer
  private filled = 0
  private index = 0

  constructor(private sink?: Sink) {
    if (sink) this.block = Buffer.allocUnsafe(AUDIO_BLOCK_BYTES)
  }

  private flush() {
    if (!this.filled || !this.block || !this.sink) return
    this.sink.write(this.index++, this.block.subarray(0, this.filled))
    this.block.fill(0, 0, this.filled)
    this.filled = 0
  }

  append(pcm: Float32Array) {
    const chunk = this.block ?? Buffer.allocUnsafe(pcm.length * 2)
    for (let i = 0; i < pcm.length; i++) {
      const sample = Math.max(-1, Math.min(1, pcm[i]))
      chunk.writeInt16LE(
        Math.round(sample * (sample < 0 ? 32768 : 32767)),
        this.block ? this.filled : i * 2,
      )
      if (this.block) {
        this.filled += 2
        if (this.filled === this.block.length) this.flush()
      }
    }
    if (!this.block) this.chunks.push(chunk)
    this.size += pcm.length * 2
  }

  finish() {
    this.flush()
    const header = Buffer.alloc(44)
    header.write('RIFF', 0)
    header.writeUInt32LE(36 + this.size, 4)
    header.write('WAVEfmt ', 8)
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(1, 20)
    header.writeUInt16LE(1, 22)
    header.writeUInt32LE(16000, 24)
    header.writeUInt32LE(32000, 28)
    header.writeUInt16LE(2, 32)
    header.writeUInt16LE(16, 34)
    header.write('data', 36)
    header.writeUInt32LE(this.size, 40)
    const result = this.sink ? header : Buffer.concat([header, ...this.chunks])
    this.chunks = []
    this.size = 0
    return result
  }

  discard() {
    this.chunks.forEach((chunk) => chunk.fill(0))
    this.chunks = []
    this.block?.fill(0)
    this.filled = this.size = 0
    this.sink?.clear()
  }
}
