import { mkdtempSync, statfsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Keep real SQLite files for reopen, permissions and deletion checks. On Linux,
// avoid syncing each disposable transaction to a busy workspace volume.
export function libraryDirectory(prefix: string) {
  if (process.platform === 'linux' && !process.env.TMPDIR && !process.env.TEMP && !process.env.TMP) {
    try {
      const { bavail, bsize } = statfsSync('/dev/shm')
      // The largest fixture writes 10 MiB plus SQLite's journal.
      if (bavail * bsize >= 64 * 1024 * 1024) return mkdtempSync(join('/dev/shm', prefix))
    } catch {
      // Some containers have no writable shared memory mount.
    }
  }
  return mkdtempSync(join(tmpdir(), prefix))
}
