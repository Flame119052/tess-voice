// Package an existing electron-builder --dir output as a native Debian package.
// dpkg-deb sets ownership in the archive. Building never installs a helper on the host.
import { execFileSync } from 'node:child_process'
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const { appId } = pkg.build
const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch]
if (process.platform !== 'linux' || !arch) throw new Error('Build on Linux x64 or arm64.')
const source = arch === 'amd64' ? 'release/linux-unpacked' : 'release/linux-arm64-unpacked'
const name = 'tess-voice'
const filename = `release/${name}_${pkg.version}_${arch}.deb`
const stage = await mkdtemp('release/deb-')
const app = join(stage, 'opt', name)
const icons = 'usr/share/icons/hicolor/1024x1024/apps'
const desktop = 'usr/share/applications'
try {
  for (const dir of ['DEBIAN', 'usr/bin', 'opt', icons, desktop]) {
    await mkdir(join(stage, dir), { recursive: true, mode: 0o755 })
  }
  await chmod(stage, 0o755)
  await cp(source, app, { recursive: true, verbatimSymlinks: true })
  // Keep the installed Chromium helper available on distributions that restrict
  // unprivileged user namespaces. No launcher flags weaken Chromium's sandbox.
  execFileSync('chmod', ['-R', 'go-w', stage])
  await chmod(join(app, 'chrome-sandbox'), 0o4755)
  await symlink(`/opt/${name}/${pkg.name}`, join(stage, 'usr/bin', name))
  await copyFile('assets/app.png', join(stage, icons, appId + '.png'))
  await writeFile(
    join(stage, desktop, pkg.desktopName),
    `[Desktop Entry]
Type=Application
Name=${pkg.productName}
Comment=${pkg.description}
Exec=/usr/bin/${name}
Icon=${appId}
Terminal=false
Categories=Utility;AudioVideo;Audio;
StartupWMClass=${pkg.productName}
`,
    { mode: 0o644 },
  )
  const size = parseInt(execFileSync('du', ['-sk', stage], { encoding: 'utf8' }), 10)
  await writeFile(
    join(stage, 'DEBIAN/control'),
    `Package: ${name}
Version: ${pkg.version}
Architecture: ${arch}
Section: sound
Priority: optional
Maintainer: ${pkg.author}
Installed-Size: ${size}
Depends: libgtk-3-0, libnss3, libxss1, libxtst6, libgbm1, libasound2, libatspi2.0-0, libxkbcommon0, libx11-6, libnotify4, libsecret-1-0, libuuid1, xdg-utils
Recommends: python3, python3-gi, gir1.2-atspi-2.0
Description: ${pkg.description}
 Hold a shortcut to dictate with a local speech model. Edit transcripts,
 manage a vocabulary and transcribe files without an external account.
`,
    { mode: 0o644 },
  )
  execFileSync(
    'dpkg-deb',
    ['--build', '--root-owner-group', '--threads-max=1', '-Zgzip', '-z3', stage, filename],
    { stdio: 'inherit' },
  )
} finally {
  await rm(stage, { recursive: true, force: true })
}
