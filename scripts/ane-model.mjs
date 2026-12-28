// Standalone staged install of the INT8 Nano encoder, full v5 decoder,
// cross-attention cache, word timing heads and tokenizers for Core ML.
import { readFile, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { dirname, join, resolve } from 'node:path'

const { url, files } = JSON.parse(await readFile(new URL('../assets/cohere-ane.json', import.meta.url)))
if (!process.argv[2]) throw Error('Provide an empty cache or model directory.')
const root = resolve(process.argv[2])
const digest = async (path) => {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path, { highWaterMark: 1048576 }), hash)
  return hash.digest('hex')
}
let transferred = 0
let verified = 0
const progress = (bytes) => {
  if (process.send) process.send({ received: bytes })
}
for (const { name, bytes, sha256 } of files) {
  const path = join(root, name)
  const existing = await stat(path).catch(() => undefined)
  if (existing?.size === bytes && (await digest(path)) === sha256) {
    verified += bytes
    progress(verified)
    continue
  }
  if (process.argv.includes('--verify')) throw Error('Missing or damaged file ' + name)
  if (existing) throw Error('A different file already exists at ' + path)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temp = path + '.' + randomUUID() + '.part'
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url + name, { signal: AbortSignal.timeout(600000) })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw Error(name + ' (HTTP ' + response.status + ')')
      }
      let received = 0
      let next = 0
      async function* chunks() {
        for await (const chunk of response.body) {
          received += chunk.length
          if (received >= next) {
            progress(verified + received)
            next = received + 1048576
          }
          if (received > bytes) throw Error('Unexpected size for ' + name)
          yield chunk
        }
      }
      await pipeline(chunks(), createWriteStream(temp, { flags: 'wx', mode: 0o600 }))
      if (received !== bytes || (await digest(temp)) !== sha256)
        throw Error('Invalid checksum for ' + name)
      await rename(temp, path)
      transferred += bytes
      verified += bytes
      progress(verified)
      break
    } catch (error) {
      await rm(temp, { force: true })
      if (attempt === 2) throw error
    }
  }
}
if (process.argv.includes('--activate')) {
  await writeFile(join(root, 'verified-v3-v5'), url + '\n', { mode: 0o600 })
}
console.log('Verified', files.length, 'Core ML files. Downloaded', transferred, 'bytes.')
