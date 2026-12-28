import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { verify } from '../recognition/store.js'
import { S1_MODEL, S1_NAME } from '../shared/normalizer.js'
import type { CleanupRequest } from './s1.js'
import { passages, s1Prefix, s1Suffix } from './s1-prompt.js'
import { S1_MAX_PASSAGE_CHARS } from './s1-config.js'

type Preparation = { prepare: true; root: string }
type Process = ChildProcessByStdio<Writable, Readable, null>
const splitPassage = 0xffffffff
const incomplete = 0xfffffffe

// The native worker owns only the pinned model and a single greedy sequence.
// Keep formatting rules, model verification and cancellation in the service.
// Only one generation is ever in flight. Pipes never carry another user's work.
export class NativeS1 extends EventEmitter {
  private child?: Process
  private checking?: Promise<boolean | undefined>
  private opening?: Promise<Process>
  private reader?: AsyncIterator<Buffer>
  private rest: Buffer = Buffer.alloc(0)
  private cancelled = new AbortController()

  constructor(
    private executable: string,
    private backends: string,
    private backend: 'cpu' | 'metal',
    private capacity: 256 | 512 = 512,
  ) {
    super()
  }

  private async read(bytes: number) {
    while (this.rest.length < bytes) {
      this.cancelled.signal.throwIfAborted()
      const block = await this.reader!.next()
      if (block.done) throw Error(S1_NAME + ' stopped before finishing.')
      this.rest = this.rest.length ? Buffer.concat([this.rest, block.value]) : block.value
      if (this.rest.length > 65540) throw Error('Oversized language model response.')
    }
    const result = this.rest.subarray(0, bytes)
    this.rest = this.rest.length === bytes ? Buffer.alloc(0) : this.rest.subarray(bytes)
    return result
  }

  preverify(root: string, signal: AbortSignal) {
    if (this.opening || this.checking || process.env.TESS_VERIFY_FULL === '1') return
    this.checking = verify(root, S1_MODEL, {
      signal: AbortSignal.any([signal, this.cancelled.signal]),
    }).catch(() => undefined)
  }

  private async open(root: string) {
    const { signal } = this.cancelled
    // Join any cold hash, then recheck the file identity and samples at
    // point of use. A replacement must pass the full digest check again.
    if ((await this.checking) === false || !(await verify(root, S1_MODEL, { signal })))
      throw Error('Verify ' + S1_NAME + ' in Models.')
    signal.throwIfAborted()
    const child = spawn(
      this.executable,
      [this.backends, join(root, S1_MODEL.filename), this.backend, String(this.capacity)],
      { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, OMP_NUM_THREADS: '1' } },
    )
    this.child = child
    const lost = () => {
      if (!signal.aborted) this.emit('exit')
    }
    child.once('error', lost)
    child.once('exit', lost)
    child.stdin.on('error', lost)
    child.stdout.on('error', lost)
    this.reader = child.stdout[Symbol.asyncIterator]()
    if ((await this.read(4)).readUInt32BE() !== 0) throw Error('Invalid language model response.')
    return child
  }

  private async generate(child: Process, prefix: string, text: string): Promise<string> {
    this.cancelled.signal.throwIfAborted()
    // Fixed-size lengths keep user-provided newlines, control-like text and
    // Unicode literal, and keep the prompt delimiters out of the input field.
    const fields = [prefix, text, s1Suffix].map((s) => Buffer.from(s, 'utf8'))
    const message = Buffer.allocUnsafe(12 + fields.reduce((n, b) => n + b.length, 0))
    let offset = 0
    for (const field of fields) {
      offset = message.writeUInt32BE(field.length, offset)
      offset += field.copy(message, offset)
    }
    child.stdin.write(message)
    const length = (await this.read(4)).readUInt32BE()
    if (length === incomplete) throw Error(S1_NAME + ' could not complete this transcript.')
    if (length === splitPassage) {
      const result: string[] = []
      for (const part of passages(text, (part) => part.length < text.length)) {
        result.push(await this.generate(child, prefix, part))
      }
      return result.join(' ')
    }
    if (length > 65536) throw Error('Invalid language model response.')
    const response = new TextDecoder('utf-8', { fatal: true }).decode(await this.read(length))
    if (/<\/?think>|<\|im_(start|end)\|>/.test(response))
      throw Error('Incomplete language model response.')
    return response.trim() || text
  }

  private async request(message: CleanupRequest | Preparation) {
    const child = await (this.opening ??= this.open(message.root))
    this.cancelled.signal.throwIfAborted()
    if ('prepare' in message) {
      this.emit('message', { prepared: true })
      return
    }
    const output: string[] = []
    const prefix = s1Prefix(message.style)
    for (const part of passages(message.text, (p) => p.length <= S1_MAX_PASSAGE_CHARS)) {
      output.push(await this.generate(child, prefix, part))
    }
    this.cancelled.signal.throwIfAborted()
    this.emit('message', { id: message.id, text: output.join(' ') })
  }

  send(message: CleanupRequest | Preparation, done: (error: Error | null) => void) {
    void this.request(message).then(
      () => done(null),
      (error) => done(error),
    )
  }

  kill(signal: 'SIGKILL') {
    this.cancelled.abort()
    this.rest = Buffer.alloc(0)
    this.child?.kill(signal)
  }
}
