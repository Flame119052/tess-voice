import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

if (process.platform === 'darwin') {
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const options = { cwd, stdio: 'inherit' }
  const helper = 'build/native/DictationBridge'
  mkdirSync(new URL('../build/native/', import.meta.url), { recursive: true })

  execFileSync(
    'xcrun',
    [
      '--sdk',
      'macosx',
      'clang',
      '-fobjc-arc',
      '-fblocks',
      '-Os',
      '-Wall',
      '-Wextra',
      '-arch',
      'arm64',
      '-arch',
      'x86_64',
      '-mmacosx-version-min=11.0',
      '-framework',
      'AppKit',
      '-framework',
      'ApplicationServices',
      '-framework',
      'Carbon',
      'src/desktop/DictationBridge.m',
      'src/desktop/AXTarget.m',
      '-o',
      helper,
    ],
    options,
  )
  // Development builds also need an executable signature on Apple silicon.
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', helper], options)
}
