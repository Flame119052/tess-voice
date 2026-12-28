import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { DesktopEvent, DesktopStatus, DesktopTarget } from './index.js'

type Helper = ChildProcessByStdio<Writable, Readable, null>
type Reply = (value: unknown) => void

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function status(value: unknown): DesktopStatus {
  const available = record(value) && value.available === true
  const accessibility = available && value.accessibility === true
  return { available, accessibility, shortcut: available && value.shortcut === true }
}

function target(value: unknown): DesktopTarget | null {
  return record(value) &&
    typeof value.token === 'string' &&
    value.token.length > 0 &&
    typeof value.app === 'string'
    ? { token: value.token, app: value.app }
    : null
}

/** Private newline-delimited IPC. Only the helper owns editor state. */
export class DesktopBridge {
  private child?: Helper
  private disposed = false
  private id = 0
  private readonly pending = new Map<number, Reply>()
  private active = false
  private held = false
  private token: string | null = null
  private inserting: string | null = null
  private reservation = 0

  constructor(
    private readonly path: string | null,
    private readonly onEvent: (event: DesktopEvent) => void,
    private readonly args: readonly string[] = [],
    private readonly timeout = 4000,
  ) {}

  private connect(): void {
    if (this.child || this.disposed || !this.path) return
    const child = spawn(this.path, this.args, { stdio: ['pipe', 'pipe', 'ignore'] })
    this.child = child
    const close = () => this.disconnect(child)
    child.once('error', close)
    child.once('exit', close)
    child.stdin.on('error', close)
    child.stdout.on('error', close)
    const input = createInterface({ input: child.stdout })
    input.once('close', close)
    input.on('line', (line) => {
      if (this.child !== child) return
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        return close()
      }
      if (!record(message)) return close()
      if (typeof message.id === 'number') {
        this.pending.get(message.id)?.(message.result)
        return
      }
      switch (message.event) {
        case 'down': {
          if (this.held) return
          this.held = true
          const reservation = this.active ? null : target(message.target)
          if (!this.active) {
            this.reservation++
            this.token = reservation?.token ?? null
          }
          this.onEvent({ type: 'down', target: reservation })
          break
        }
        case 'up':
          if (!this.held) return
          this.held = false
          this.onEvent({ type: 'up' })
          break
        case 'escape':
        case 'interrupted':
          this.reservation++
          this.token = null
          this.active = this.held = false
          this.onEvent({ type: message.event })
          break
        default:
          close()
      }
    })
  }

  private disconnect(child: Helper): void {
    if (child !== this.child) return
    delete this.child
    child.stdin.destroy()
    child.stdout.destroy()
    if (child.exitCode === null && !child.killed) child.kill()
    for (const settle of this.pending.values()) settle(null)
    // At insertion the mic is already stopped. Let the caller present the
    // transcript for review when the helper could not confirm the write.
    const interrupt = !this.inserting && (this.active || this.held)
    this.reservation++
    this.inserting = null
    this.token = null
    this.active = this.held = false
    if (interrupt && !this.disposed) this.onEvent({ type: 'interrupted' })
  }

  private send(message: Record<string, unknown>): void {
    const child = this.child
    if (!child) return
    try {
      child.stdin.write(JSON.stringify(message) + '\n')
    } catch {
      this.disconnect(child)
    }
  }

  private request(message: Record<string, unknown>): Promise<unknown> {
    const child = this.child
    if (!child) return Promise.resolve(null)
    const id = ++this.id
    return new Promise((resolve) => {
      // A hung helper must never apply a late insertion after review is offered.
      const timeout = setTimeout(() => this.disconnect(child), this.timeout)
      this.pending.set(id, (value) => {
        clearTimeout(timeout)
        this.pending.delete(id)
        resolve(value)
      })
      this.send({ id, ...message })
    })
  }

  async configure(shortcut: object | null): Promise<DesktopStatus> {
    this.connect()
    return status(await this.request({ op: 'configure', shortcut }))
  }

  async status(prompt: boolean): Promise<DesktopStatus> {
    this.connect()
    return status(await this.request({ op: 'status', prompt }))
  }

  async capture(): Promise<DesktopTarget | null> {
    this.connect()
    const request = ++this.reservation
    this.token = null
    const reservation = target(await this.request({ op: 'capture' }))
    if (request !== this.reservation) return null
    if (reservation) this.token = reservation.token
    return reservation
  }

  async insert(token: string, text: string): Promise<boolean> {
    if (!token || token !== this.token) return false
    this.token = null
    if (!text.trim() || text.length > 100_000 || text.includes('\0')) {
      this.release(token)
      return false
    }
    this.inserting = token
    try {
      const deadline = Date.now() + this.timeout / 2
      return (await this.request({ op: 'insert', token, text, deadline })) === true
    } finally {
      if (this.inserting === token) this.inserting = null
    }
  }

  release(token: string): void {
    if (token === this.token) this.token = null
    if (token === this.inserting) this.inserting = null
    this.send({ op: 'release', token })
  }

  setActive(active: boolean): void {
    this.active = active
    this.send({ op: 'active', active })
  }

  dispose(): void {
    this.disposed = true
    if (this.child) this.disconnect(this.child)
  }
}
