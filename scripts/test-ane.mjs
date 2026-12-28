import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
const [binary, directory, clips] = process.argv.slice(2)
const t0 = performance.now()
const worker = spawn(binary, [directory, '--plan'], { stdio: ['pipe', 'pipe', 'inherit'] })
const lines = createInterface({ input: worker.stdout })[Symbol.asyncIterator]()
const receive = async () => {
  const line = await lines.next()
  if (line.done) throw Error('No worker reply.')
  const r = JSON.parse(line.value)
  if (r.error) throw Error(r.error)
  return r
}
try {
  const ready = await receive()
  console.log(ready, 'including the planning probe', Math.round(performance.now() - t0), 'ms')
  assert.equal(ready.device, 'cpuAndNeuralEngine')
  const results = []
  for (const name of ['quiet', 'noisy', 'technical', 'quiet']) {
    const pcm = (await readFile(join(clips, name + '.f32le'))).toString('base64')
    const start = performance.now()
    const id = crypto.randomUUID()
    worker.stdin.write(JSON.stringify({ id, pcm, language: 'en' }) + '\n')
    const r = await receive()
    console.log(
      name,
      r.text,
      r.words?.length,
      'words',
      Math.round(performance.now() - start),
      'ms',
      'encoder',
      r.encoderMs,
      'decoder',
      r.decoderMs,
    )
    assert.equal(r.id, id)
    results.push({ name, ...r })
  }
  for (const result of results) {
    assert.ok(result.words?.some((w) => w.endMs > w.startMs))
    if (result.name !== 'technical') assert.match(result.text, /meeting for tomorrow afternoon/i)
  }
} finally {
  worker.stdin.end()
  if (worker.exitCode == null) await once(worker, 'exit')
}
