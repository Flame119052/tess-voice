import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { StreamOptions, TranscribeModel } from 'transcribe-cpp'
import { BatchSpeech } from './batch.js'
import { COHERE_NANO_ID, releaseFor } from './models.js'
import { verify } from './store.js'

type Process = ChildProcessByStdio<Writable, Readable, null>
const maxFrame = 4 * 1024 * 1024
const timestampKinds = ['none', 'auto', 'segment', 'word', 'token']

class Frame {
  private at = 0
  constructor(private data: Buffer) {}
  take(n: number) {
    if (n > this.data.length - this.at) throw Error('Incomplete Nano response.')
    const start = this.at
    this.at += n
    return this.data.subarray(start, this.at)
  }
  number(max = 0xffffffff) {
    const n = this.take(4).readUInt32LE()
    if (n > max) throw Error('Invalid Nano response.')
    return n
  }
  text() {
    return this.take(this.number(maxFrame)).toString('utf8')
  }
  items(token = false) {
    const n = this.number(32768)
    return Array.from({ length: n }, () => {
      const text = this.text()
      const t0Ms = this.take(4).readInt32LE()
      const t1Ms = this.take(4).readInt32LE()
      return token ? { text, t0Ms, t1Ms, p: this.take(4).readFloatLE() } : { text, t0Ms, t1Ms }
    })
  }
  end() {
    if (this.at !== this.data.length) throw Error('Unexpected Nano response data.')
  }
}

export function readNanoResult(data: Buffer) {
  const frame = new Frame(data)
  const kind = frame.number()
  if (kind === 0xffffffff) throw Error('Nano could not decode this audio. ' + frame.text())
  if (kind >= timestampKinds.length) throw Error('Invalid Nano timestamp format.')
  const result = {
    timestampKind: timestampKinds[kind],
    aborted: !!frame.number(1),
    truncated: !!frame.number(1),
    language: frame.text(),
    text: frame.text(),
    segments: frame.items(),
    words: frame.items(),
    tokens: frame.items(true),
  }
  frame.end()
  return result
}

// The signed helper speaks only to this service. One request at a time,
// with the exact same transcribe.cpp model and inference settings as the
// Node binding. Keep native crashes and cancellation outside the service.
export class NativeNano extends BatchSpeech {
  private readonly verification = Promise.withResolvers<boolean>()
  readonly verified = this.verification.promise
  private child?: Process
  private opening?: Promise<TranscribeModel>
  private reader?: AsyncIterator<Buffer>
  private buffer: Buffer = Buffer.alloc(0)
  private cancelled = new AbortController()
  private pending = false
  constructor(
    private executable: string,
    private backends: string,
    private root: string,
    private backend = 'auto',
  ) {
    super()
  }

  protected stop() {
    this.verification.resolve(false)
    this.cancelled.abort()
    this.buffer = Buffer.alloc(0)
    this.child?.kill('SIGKILL')
  }

  private async read(size: number) {
    const result = Buffer.allocUnsafe(size)
    for (let at = 0; at < size;) {
      this.cancelled.signal.throwIfAborted()
      if (!this.buffer.length) {
        const part = await this.reader!.next()
        if (part.done) throw Error('Nano stopped before finishing.')
        this.buffer = part.value
      }
      const n = this.buffer.copy(result, at)
      this.buffer = this.buffer.subarray(n)
      at += n
    }
    return result
  }

  private async frame() {
    const n = (await this.read(4)).readUInt32LE()
    if (n < 4 || n > maxFrame) throw Error('Invalid Nano response length.')
    return this.read(n)
  }

  protected model() {
    return (this.opening ??= this.open())
  }

  private async open() {
    const { signal } = this.cancelled
    const release = releaseFor(COHERE_NANO_ID)
    if (!(await verify(this.root, release, { signal })))
      throw Error('Verify ' + release.name + ' in Models.')
    signal.throwIfAborted()
    this.verification.resolve(true)
    const child = spawn(
      this.executable,
      [this.backends, join(this.root, release.filename), this.backend],
      {
        stdio: ['pipe', 'pipe', 'ignore'],
        env: { ...process.env, OMP_NUM_THREADS: '1' },
      },
    )
    this.child = child
    const lost = () => this.kill()
    child.once('error', lost)
    child.once('exit', lost)
    child.stdin.on('error', lost)
    child.stdout.on('error', lost)
    this.reader = child.stdout[Symbol.asyncIterator]()
    const reply = new Frame(await this.frame())
    const vocabulary = !!reply.number(1)
    const languages = Array.from({ length: reply.number(256) }, () => reply.text())
    reply.end()
    return {
      capabilities: { languages, maxTimestampKind: 'word', supportsStreaming: false },
      accepts: () => false,
      supports: (feature: string) => vocabulary && feature === 'vocabulary',
      createSession: ({ nThreads }: { nThreads: number }) => {
        let first = true
        return {
          run: async (pcm: Float32Array, options: StreamOptions) => {
            if (this.closed || this.pending) throw Error('Nano is unavailable.')
            this.pending = true
            try {
              if (options.task === 'translate') throw Error('Nano does not support translation.')
              const terms = options.vocabulary ?? []
              const fields = [options.language ?? '', ...terms].map((value) => Buffer.from(value))
              const header = Buffer.allocUnsafe(16 + fields.reduce((n, buf) => n + 4 + buf.length, 0))
              header.writeUInt32LE(pcm.length, 0)
              header.writeUInt32LE(nThreads, 4)
              header.writeUInt32LE(Number(first), 8)
              header.writeUInt32LE(terms.length, 12)
              let at = 16
              for (const field of fields) {
                at = header.writeUInt32LE(field.length, at)
                at += field.copy(header, at)
              }
              child.stdin.write(header)
              child.stdin.write(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength))
              first = false
              return readNanoResult(await this.frame())
            } finally {
              this.pending = false
            }
          },
          dispose: () => {},
        }
      },
    } as unknown as TranscribeModel
  }
}
