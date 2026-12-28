// Compare two extracted installer payloads or Contents/Resources directories.
// Includes process startup and a fresh SQLite library. No model or mic access.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const roots = process.argv.slice(2)
assert.equal(roots.length, 2, 'Pass the earlier and current payload directories.')
const times = [[], []]
for (let run = 0; run < 5; run++) {
  for (const index of run % 2 ? [1, 0] : [0, 1]) {
    const profile = mkdtempSync(join(tmpdir(), 'tess-test-engine-'))
    const service = resolve(roots[index], 'dist/src/main/mac-service.js')
    const start = performance.now()
    const proc = spawn(
      process.execPath,
      ['--no-warnings', '--max-semi-space-size=4', service, profile],
      {
        stdio: ['pipe', 'pipe', 'inherit'],
        timeout: 30_000,
        env: { ...process.env, NODE_LLAMA_CPP_SKIP_DOWNLOAD: 'true' },
      },
    )
    const closed = once(proc, 'close')
    try {
      const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
      proc.stdin.write(JSON.stringify({ op: 'init', requestId: 1 }) + '\n')
      const ready = JSON.parse((await lines.next()).value)
      assert.equal(ready.result?.shortcut?.key, 49)
      times[index].push(Math.round(performance.now() - start))
      proc.stdin.write(JSON.stringify({ op: 'list', requestId: 2 }) + '\n')
      assert.deepEqual(JSON.parse((await lines.next()).value).result, [])
      proc.stdin.end()
      assert.equal((await closed)[0], 0)
    } finally {
      if (proc.exitCode === null) proc.kill()
      await closed.catch(() => {})
      rmSync(profile, { recursive: true, force: true })
    }
  }
}
for (const [index, samplesMs] of times.entries()) {
  const medianMs = [...samplesMs].sort((a, b) => a - b)[2]
  console.log(JSON.stringify({ root: roots[index], samplesMs, medianMs }))
}
