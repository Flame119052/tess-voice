// Only the publisher needs the private key. Never copy it into a build.
import { execFileSync } from 'node:child_process'
import { sign } from 'node:crypto'
import { readFileSync, writeFileSync, readdirSync, copyFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { hash, decision } from './mac-update.mjs'

const [command, root, output] = process.argv.slice(2)
if (command === 'stamp') {
  const plist = readFileSync(join(root, 'assets/native-info.plist'), 'utf8')
  const get = (key) => plist.split('<key>' + key + '</key><string>')[1].split('</string>')[0]
  const build = Number(get('CFBundleVersion'))
  const channel = process.env.TESS_CHANNEL ?? 'beta'
  if (!['beta', 'stable'].includes(channel) || !Number.isSafeInteger(build))
    throw Error('Invalid channel/build')
  const version = get('CFBundleShortVersionString') + (channel === 'beta' ? '-beta.' + build : '')
  // Only host sources and its Info.plist are rebuilt in a quick update.
  const inputs = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((x) => x.isFile())
    .map((x) => join(x.parentPath, x.name).slice(root.length + 1))
    .sort()
    .filter(
      (x) =>
        x !== 'update.json' &&
        !x.startsWith('src/mac/app/') &&
        !x.startsWith('src/desktop/') &&
        x !== 'assets/native-info.plist',
    )
    .map((x) => [x, hash(readFileSync(join(root, x)))])
  const components = hash(JSON.stringify(inputs))
  writeFileSync(
    join(root, 'update.json'),
    JSON.stringify({ channel, version, build, components }) + '\n',
  )
} else if (command === 'sign') {
  const archive = resolve(root)
  const bytes = readFileSync(archive)
  const payload = execFileSync('unzip', ['-p', archive, 'Tess Voice/Resources/trial.tar.gz'], {
    maxBuffer: 32 * 1024 * 1024,
  })
  const stamp = JSON.parse(execFileSync('tar', ['-xzOf', '-', 'update.json'], { input: payload }))
  const message = JSON.stringify({ ...stamp, sha256: hash(bytes), bytes: bytes.length })
  const key = readFileSync(join(homedir(), '.local/share/tess-voice-publisher/update-signing.pem'))
  const envelope = { message, signature: sign(null, Buffer.from(message), key).toString('base64') }
  const release = decision(envelope, stamp.channel, { build: 0 })
  if (release.channel === 'beta') copyFileSync(archive, join(output, release.sha256 + '.zip'))
  writeFileSync(join(output, release.channel + '.json'), JSON.stringify(envelope) + '\n')
  console.log(release.channel, release.version, release.sha256)
} else throw Error('Expected stamp or sign')
