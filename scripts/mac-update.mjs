// Runs in the bundled Node helper, never in the dictation service.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const repository = 'Flame119052/tess-voice'
const feed = 'https://raw.githubusercontent.com/' + repository + '/updates/'
export const publisher = createPublicKey({
  key: Buffer.from('MCowBQYDK2VwAyEA45uJwDpXdApsqNe0vVmM1Dky+KlWZ6Vu7bPsVNQ7E94=', 'base64'),
  type: 'spki',
  format: 'der',
})
const digest = /^[a-f0-9]{64}$/
export const hash = (data) => createHash('sha256').update(data).digest('hex')

export function decision(envelope, channel, installed, key = publisher) {
  const { message, signature } = envelope
  if (
    typeof message !== 'string' ||
    !verify(null, Buffer.from(message), key, Buffer.from(signature, 'base64'))
  )
    throw Error('Invalid update signature')
  const item = JSON.parse(message)
  if (
    !['stable', 'beta'].includes(channel) ||
    channel !== item.channel ||
    !Number.isSafeInteger(item.build) ||
    item.build < 1 ||
    !Number.isSafeInteger(installed.build) ||
    typeof item.version !== 'string' ||
    !(channel === 'beta' ? /^\d+\.\d+\.\d+-beta\.\d+$/ : /^\d+\.\d+\.\d+$/).test(item.version) ||
    typeof item.sha256 !== 'string' ||
    typeof item.components !== 'string' ||
    !digest.test(item.sha256) ||
    !digest.test(item.components) ||
    !Number.isSafeInteger(item.bytes) ||
    item.bytes < 1 ||
    item.bytes > 32 * 1024 * 1024
  )
    throw Error('Invalid update metadata')
  if (item.build <= installed.build) return null
  return { ...item, quick: item.components === installed.components && item.bytes <= 3 * 1024 * 1024 }
}

async function download(url, limit) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(limit > 65536 ? 90000 : 15000),
    headers: { 'cache-control': 'no-cache' },
  })
  if (!response.ok) throw Error('GitHub returned ' + response.status)
  let length = 0
  const chunks = []
  for await (const chunk of response.body) {
    length += chunk.length
    if (length > limit) throw Error('Update exceeds size limit')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export function checkPackage(bytes, item) {
  if (bytes.length !== item.bytes || hash(bytes) !== item.sha256)
    throw Error('Update file did not match the signed release')
}

async function run() {
  const [action, channel, expected, installedApp] = process.argv.slice(2)
  if (!['stable', 'beta'].includes(channel)) throw Error('Unknown update channel')
  const local = JSON.parse(readFileSync(new URL('../update.json', import.meta.url)))
  const envelope = JSON.parse(await download(feed + channel + '.json', 65536))
  const item = decision(envelope, channel, local)
  if (action === 'check') return item ?? {}
  if (action !== 'prepare' || !item || item.sha256 !== expected)
    throw Error('Release changed. Check again.')
  const url =
    channel === 'beta'
      ? feed + item.sha256 + '.zip'
      : 'https://github.com/' +
        repository +
        '/releases/download/v' +
        item.version +
        '/tess-voice-Mac.zip'
  const bytes = await download(url, item.bytes)
  checkPackage(bytes, item)
  const dir = process.cwd()
  const archive = join(dir, 'update.zip')
  writeFileSync(archive, bytes, { flag: 'wx', mode: 0o600 })
  const exec = (command, args) => execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'] })
  exec('/usr/bin/ditto', ['-x', '-k', archive, dir])
  const folder = join(dir, 'Tess Voice')
  exec('/bin/bash', [
    join(folder, 'Resources/prepare-update.sh'),
    installedApp,
    dir,
    item.quick ? 'quick' : 'full',
  ])
  const staged = JSON.parse(readFileSync(join(dir, 'Tess Voice.app/Contents/Resources/update.json')))
  for (const field of ['channel', 'version', 'build', 'components']) {
    if (staged[field] !== item[field]) throw Error('Staged version mismatch')
  }
  return item
}
if (import.meta.main) {
  run()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
}
