import { join } from 'node:path'
import { DesktopBridge } from '../desktop/bridge.js'
import type { DesktopEvent, DesktopStatus, DesktopTarget } from '../desktop/index.js'

const modifiers = new Map([
  ['shift', 1], ['control', 4], ['ctrl', 4], ['commandorcontrol', 4], ['cmdorctrl', 4],
  ['alt', 8], ['option', 8], ['meta', 64], ['super', 64], ['command', 64], ['cmd', 64],
])
const named = new Map([
  ['space', 'space'], ['return', 'Return'], ['enter', 'Return'], ['tab', 'Tab'],
  ['backspace', 'BackSpace'], ['delete', 'Delete'], ['up', 'Up'], ['down', 'Down'],
  ['left', 'Left'], ['right', 'Right'], ['home', 'Home'], ['end', 'End'],
])

/** Never reserve plain typing keys, Escape, or just part of an unsupported chord. */
export function parseX11Shortcut(accelerator: string) {
  const parts = accelerator.toLowerCase().split('+').map(part => part.trim())
  const last = parts.pop()!
  const fn = /^f([1-9]|1\d|20)$/.test(last)
  const key = fn ? last.toUpperCase() : named.get(last) ?? (/^[a-z0-9,./;='\[\]\\`-]$/.test(last) ? last : null)
  let mask = 0
  for (const part of parts) {
    const bit = modifiers.get(part)
    if (!bit || (mask & bit)) return null
    mask |= bit
  }
  return key && (fn || (mask & ~1)) ? { key, mask } : null
}

export class LinuxDesktop {
  private readonly bridge: DesktopBridge

  constructor(nativeDirectory: string, onEvent: (event: DesktopEvent) => void) {
    const x11 = process.platform === 'linux' && process.env.DISPLAY &&
      !process.env.WAYLAND_DISPLAY && process.env.XDG_SESSION_TYPE !== 'wayland'
    this.bridge = new DesktopBridge(x11 ? '/usr/bin/python3' : null, onEvent,
      ['-I', '-B', '-u', join(nativeDirectory, 'x11.py')])
  }

  configure(accelerator: string | null): Promise<DesktopStatus> {
    return this.bridge.configure(accelerator ? parseX11Shortcut(accelerator) : null)
  }
  status(prompt = false): Promise<DesktopStatus> { return this.bridge.status(prompt) }
  capture(): Promise<DesktopTarget | null> { return this.bridge.capture() }
  insert(token: string, text: string): Promise<boolean> { return this.bridge.insert(token, text) }
  release(token: string): void { this.bridge.release(token) }
  setActive(active: boolean): void { this.bridge.setActive(active) }
  dispose(): void { this.bridge.dispose() }
}
