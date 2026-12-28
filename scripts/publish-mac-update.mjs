// Publish only an explicitly selected, tested ZIP. Never include a working tree.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { decision, checkPackage } from './mac-update.mjs'

const [, , channel, zip, remote = 'origin', mode] = process.argv
if (
  !['beta', 'stable'].includes(channel) ||
  !zip ||
  !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(remote) ||
  !['--publish', '--dry-run'].includes(mode)
)
  throw Error('Expected beta|stable ZIP REMOTE --dry-run|--publish')
const dir = mkdtempSync(join(tmpdir(), 'tess-release-'))
try {
  const git = (...args) =>
    execFileSync('git', args, {
      encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: join(dir, 'index') },
    }).trim()
  const archive = resolve(zip)
  execFileSync(process.execPath, ['scripts/mac-release.mjs', 'sign', archive, dir], { stdio: 'inherit' })
  const read = (raw, track) => decision(JSON.parse(raw), track, { build: 0 })
  const file = channel + '.json'
  const update = read(readFileSync(join(dir, file)), channel)
  git('fetch', '--no-tags', remote, 'refs/heads/updates')
  const base = git('rev-parse', 'FETCH_HEAD')
  git('read-tree', base)
  for (const track of ['beta', 'stable']) {
    const name = track + '.json'
    if (!git('ls-tree', base, '--', name)) continue
    const old = read(git('show', base + ':' + name), track)
    if (old.build >= update.build) throw Error('Increase CFBundleVersion above both published builds')
    if (track === channel && channel === 'beta')
      git('update-index', '--force-remove', '--', old.sha256 + '.zip')
  }
  function add(name) {
    const blob = git('hash-object', '-w', join(dir, name))
    git('update-index', '--add', '--cacheinfo', '100644,' + blob + ',' + name)
  }
  if (channel === 'beta') add(update.sha256 + '.zip')
  else {
    const url =
      'https://github.com/Flame119052/tess-voice/releases/download/v' +
      update.version +
      '/tess-voice-Mac.zip'
    const response = await fetch(url, { signal: AbortSignal.timeout(90000) })
    if (!response.ok) throw Error('Upload the tested Stable ZIP to the matching GitHub Release first')
    checkPackage(Buffer.from(await response.arrayBuffer()), update)
  }
  add(file)
  const tree = git('write-tree')
  console.log(git('diff', '--stat', base, tree))
  if (mode === '--publish') {
    const commit = git('commit-tree', tree, '-p', base, '-m', 'Publish Tess Voice ' + update.version)
    git('push', remote, commit + ':refs/heads/updates')
    console.log('Published', commit)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
