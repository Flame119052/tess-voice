import { join } from 'node:path'
import { DesktopBridge } from './bridge.js'
import { parseShortcut } from './shortcut.js'

export type DesktopStatus = {
  /** The native helper is running on this system. */
  available: boolean
  accessibility: boolean
  /** macOS accepted the event tap and the requested accelerator. */
  shortcut: boolean
}

/** A single-use reservation, never a copy of the user's selection or draft. */
export type DesktopTarget = { token: string; app: string }
export type DesktopEvent =
  { type: 'down'; target: DesktopTarget | null } | { type: 'up' | 'escape' | 'interrupted' }

export { parseShortcut }

/** Main-process adapter. A missing helper or untrusted target always means review. */
export class MacDesktop {
  private readonly bridge: DesktopBridge

  constructor(nativeDirectory: string, onEvent: (event: DesktopEvent) => void) {
    this.bridge = new DesktopBridge(
      process.platform === 'darwin' ? join(nativeDirectory, 'DictationBridge') : null,
      onEvent,
    )
  }

  /** Use null to disable the global shortcut. Hold/toggle is interpreted by the caller. */
  configure(accelerator: string | null): Promise<DesktopStatus> {
    return this.bridge.configure(accelerator == null ? null : parseShortcut(accelerator))
  }

  status(prompt = false): Promise<DesktopStatus> {
    return this.bridge.status(prompt)
  }

  /** For recording initiated without a global key press. On key down use event.target. */
  capture(): Promise<DesktopTarget | null> {
    return this.bridge.capture()
  }

  /** Only send a final, accepted transcript. False means keep the text for review. */
  insert(token: string, text: string): Promise<boolean> {
    return this.bridge.insert(token, text)
  }

  /** Release on every cancellation, rejected start or choice to review. */
  release(token: string): void {
    this.bridge.release(token)
  }

  /** Reserve Escape only while recording or awaiting a transcript. */
  setActive(active: boolean): void {
    this.bridge.setActive(active)
  }

  dispose(): void {
    this.bridge.dispose()
  }
}
