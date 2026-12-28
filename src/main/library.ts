import { DatabaseSync } from 'node:sqlite'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Entry } from '../shared/api.js'
import { defaultPreferences, preferencesSchema, type Preferences } from '../shared/preferences.js'
import type { Transcript } from '../recognition/index.js'
import { WaveRecording, AUDIO_BLOCK_BYTES } from './audio.js'

const editSchema = z
  .object({
    title: z.string().max(512).optional(),
    notes: z.string().max(500_000).optional(),
    text: z.string().max(500_000).optional(),
  })
  .strict()

// Session-only rows never touch the file-backed database, even after a crash.
type MemoryRow = { entry: Entry; detail: Transcript }

export class Library {
  private db: DatabaseSync
  private memory = new Map<string, MemoryRow>()
  private trim?: NodeJS.Timeout
  preferences: Preferences

  constructor(directory: string, platform = process.platform) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, 'library.sqlite')
    this.db = new DatabaseSync(path)
    if (platform !== 'win32') chmodSync(path, 0o600)
    this.db.exec(`
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;
      PRAGMA auto_vacuum = INCREMENTAL;
      PRAGMA temp_store = FILE;
      PRAGMA temp.auto_vacuum = FULL;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL,
        detail TEXT NOT NULL, audio BLOB
      );
      CREATE INDEX IF NOT EXISTS entries_by_date ON entries(created DESC);
      CREATE TABLE IF NOT EXISTS drawings (
        entry TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
        slot INTEGER NOT NULL, offsetMs INTEGER NOT NULL, image BLOB NOT NULL,
        PRIMARY KEY(entry,slot)
      );
      CREATE TABLE IF NOT EXISTS audio_blocks (
        entry TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
        slot INTEGER NOT NULL, pcm BLOB NOT NULL,
        PRIMARY KEY(entry,slot)
      ) WITHOUT ROWID;
      CREATE TEMP TABLE capture_audio (
        entry TEXT NOT NULL, slot INTEGER NOT NULL, pcm BLOB NOT NULL,
        PRIMARY KEY(entry,slot)
      ) WITHOUT ROWID;
    `)
    const row = this.db.prepare("SELECT value FROM settings WHERE key='preferences'").get()
    const defaults = defaultPreferences(platform)
    this.preferences = row
      ? preferencesSchema.parse({ ...defaults, ...JSON.parse(String(row.value)) })
      : defaults
    this.prune()
    this.reclaim()
  }

  save(input: Preferences) {
    const next = preferencesSchema.parse(input)
    const changedRetention = next.retention !== this.preferences.retention
    if (next.retention === 'session') next.keepAudio = false
    this.db
      .prepare("INSERT OR REPLACE INTO settings VALUES ('preferences', ?)")
      .run(JSON.stringify(next))
    this.preferences = next
    if (changedRetention) this.prune()
    return next
  }

  readPersonal(key: 'voice' | 'lessons'): unknown {
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)
    if (!row) return
    try {
      return JSON.parse(String(row.value))
    } catch {
      return
    }
  }

  writePersonal(key: 'voice' | 'lessons', data: unknown) {
    if (data === null) this.db.prepare('DELETE FROM settings WHERE key=?').run(key)
    else this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key, JSON.stringify(data))
  }

  private prune() {
    const retention = this.preferences.retention
    if (retention === 'forever') return
    const result =
      retention === 'session'
        ? this.db.prepare('DELETE FROM entries').run()
        : this.db
            .prepare('DELETE FROM entries WHERE created < ?')
            .run(Date.now() - Number(retention) * 86400000)
    if (result.changes) this.reclaim()
  }

  // A long meeting can free far more pages than a single vacuum slice.
  // Yield between slices so the speech service can keep accepting audio.
  // Never run an unbounded database rebuild as part of normal startup.
  private reclaim(explicit = false) {
    if (this.trim) return
    try {
      const pages = () => Number(this.db.prepare('PRAGMA freelist_count').get()?.freelist_count)
      const free = pages()
      if (!free) return
      if (!Number(this.db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum)) {
        // A pre-upgrade file needs one VACUUM to enable incremental returns.
        // Do this only after a requested deletion with a small live database.
        if (!explicit) return
        const total = Number(this.db.prepare('PRAGMA page_count').get()?.page_count)
        const page = Number(this.db.prepare('PRAGMA page_size').get()?.page_size)
        if (free * page >= 1_048_576 && (total - free) * page <= 8_388_608) {
          this.db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM')
        }
        return
      }
      this.db.exec('PRAGMA incremental_vacuum(512)')
      const remaining = pages()
      if (remaining > 0 && remaining < free) {
        this.trim = setTimeout(() => {
          this.trim = undefined
          this.reclaim()
        }, 125)
        this.trim.unref()
      }
    } catch {
      // Deletion has already committed. A busy disk can be retried on the next launch.
    }
  }

  add(item: Entry, detail: Transcript, audio?: Buffer) {
    const entry = {
      ...item,
      audio: !!audio && this.preferences.keepAudio && this.preferences.retention !== 'session',
    }
    if (this.preferences.retention === 'session') {
      this.memory.set(entry.id, { entry, detail })
    } else {
      const segmented = entry.audio && audio?.length === 44 && audio.readUInt32LE(40) > 0
      if (segmented) this.db.exec('BEGIN')
      try {
        this.db
          .prepare('INSERT INTO entries VALUES (?,?,?,?,?)')
          .run(
            entry.id,
            entry.created,
            JSON.stringify(entry),
            JSON.stringify(detail),
            entry.audio ? audio! : null,
          )
        if (segmented) {
          const moved = this.db
            .prepare('INSERT INTO audio_blocks SELECT * FROM capture_audio WHERE entry=?')
            .run(entry.id)
          if (Number(moved.changes) !== Math.ceil(audio!.readUInt32LE(40) / AUDIO_BLOCK_BYTES))
            throw Error('Missing audio block.')
          this.db.exec('COMMIT')
        }
      } catch (error) {
        if (segmented) this.db.exec('ROLLBACK')
        throw error
      }
    }
    return entry
  }

  list(): Entry[] {
    this.prune()
    const rows = this.db.prepare('SELECT data FROM entries ORDER BY created DESC').all()
    const entries = rows.map((row) => JSON.parse(String(row.data)) as Entry)
    return entries
      .concat(Array.from(this.memory.values(), ({ entry }) => entry))
      .sort((a, b) => b.created - a.created)
  }

  get(id: string): Entry {
    const cached = this.memory.get(id)
    if (cached) return cached.entry
    const row = this.db.prepare('SELECT data FROM entries WHERE id = ?').get(id)
    if (!row) throw new Error('This transcript is no longer available.')
    return JSON.parse(String(row.data))
  }

  /** The AppKit sidebar doesn't need a full meeting or its alternative words. */
  summaries(limit = 100, offset = 0, meetings = false, query = '') {
    this.prune()
    const rows = this.db
      .prepare(
        `SELECT id, created, json_extract(data,'$.kind') AS kind,
        json_extract(data,'$.duration') AS duration, json_extract(data,'$.title') AS title,
        substr(json_extract(data,'$.text'),1,160) AS text, json_extract(data,'$.app') AS app,
        EXISTS(SELECT 1 FROM drawings WHERE entry=entries.id) AS illustrated
      FROM entries WHERE (json_extract(data,'$.kind') = 'meeting') = ?
        AND (?='' OR instr(lower(json_extract(data,'$.text') || ' ' || json_extract(data,'$.title') || ' ' || json_extract(data,'$.notes')),lower(?))>0)
      ORDER BY created DESC LIMIT ? OFFSET ?`,
      )
      .all(Number(meetings), query, query, limit, offset)
    if (!this.memory.size) return rows
    const volatile = [...this.memory.values()]
      .map(({ entry }) => entry)
      .filter(
        (e) =>
          (e.kind === 'meeting') === meetings &&
          [e.text, e.title, e.notes].join(' ').toLowerCase().includes(query.toLowerCase()),
      )
      .sort((a, b) => b.created - a.created)
      .slice(offset, offset + limit)
      .map(({ id, created, title, kind, text, duration, app }) => ({
        id,
        created,
        title,
        kind,
        text: text.slice(0, 160),
        duration,
        app,
      }))
    return [...volatile, ...rows].sort((a, b) => Number(b.created) - Number(a.created)).slice(0, limit)
  }

  saveDrawings(id: string, images: { offsetMs: number; jpeg: string }[]) {
    if (
      this.preferences.retention === 'session' ||
      !this.preferences.keepDrawings ||
      this.memory.has(id)
    )
      return false
    if (images.length > 8) throw Error('Use up to eight drawings in a dictation.')
    const insert = this.db.prepare('INSERT INTO drawings VALUES (?,?,?,?)')
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM drawings WHERE entry=?').run(id)
      for (const [index, image] of images.entries()) {
        const bytes = Buffer.from(image.jpeg, 'base64')
        if (
          bytes.length > 1_500_000 ||
          bytes[0] !== 255 ||
          bytes[1] !== 216 ||
          !Number.isSafeInteger(image.offsetMs) ||
          image.offsetMs < 0
        )
          throw Error('Invalid screenshot.')
        insert.run(id, index, image.offsetMs, bytes)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return true
  }
  drawings(id: string) {
    return this.db
      .prepare('SELECT offsetMs,image FROM drawings WHERE entry=? ORDER BY slot')
      .all(id)
      .map((row) => ({
        offsetMs: row.offsetMs,
        jpeg: Buffer.from(row.image as Uint8Array).toString('base64'),
      }))
  }
  deleteDrawings(id: string) {
    this.db.prepare('DELETE FROM drawings WHERE entry=?').run(id)
    this.reclaim(true)
  }

  details(id: string): Transcript {
    const cached = this.memory.get(id)
    if (cached) return cached.detail
    const row = this.db.prepare('SELECT detail FROM entries WHERE id = ?').get(id)
    if (!row) throw new Error('This transcript is no longer available.')
    return JSON.parse(String(row.detail))
  }

  audio(id: string): Uint8Array {
    const row = this.db.prepare('SELECT audio FROM entries WHERE id = ?').get(id)
    if (!(row?.audio instanceof Uint8Array))
      throw new Error('There is no saved recording for this transcript.')
    if (row.audio.length !== 44) return row.audio
    const header = Buffer.from(row.audio)
    const output = Buffer.alloc(44 + header.readUInt32LE(40))
    output.set(header)
    let offset = 44
    for (const block of this.db
      .prepare('SELECT pcm FROM audio_blocks WHERE entry=? ORDER BY slot')
      .iterate(id)) {
      const bytes = block.pcm as Uint8Array
      output.set(bytes, offset)
      offset += bytes.byteLength
    }
    if (offset !== output.length) throw Error('Incomplete recording.')
    return output
  }

  // Bounded playback for new recordings and existing single-BLOB WAV files.
  audioBlock(id: string, slot: number) {
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= 1800)
      throw Error('Invalid recording position.')
    const row = this.db
      .prepare('SELECT length(audio) AS length,substr(audio,1,44) AS header FROM entries WHERE id=?')
      .get(id)
    if (!(row?.header instanceof Uint8Array) || row.header.length !== 44)
      throw Error('There is no saved recording for this transcript.')
    const length = Buffer.from(row.header).readUInt32LE(40)
    const start = slot * AUDIO_BLOCK_BYTES
    const value =
      Number(row.length) > 44
        ? this.db
            .prepare('SELECT substr(audio,?,?) AS pcm FROM entries WHERE id=?')
            .get(45 + start, AUDIO_BLOCK_BYTES, id)
        : this.db.prepare('SELECT pcm FROM audio_blocks WHERE entry=? AND slot=?').get(id, slot)
    if (
      !(value?.pcm instanceof Uint8Array) ||
      value.pcm.length !== Math.min(AUDIO_BLOCK_BYTES, length - start)
    )
      throw Error('Incomplete recording.')
    return { pcm: Buffer.from(value.pcm).toString('base64'), last: start + value.pcm.length === length }
  }

  // Only for explicitly retained audio. A TEMP table keeps a long meeting
  // out of the JavaScript heap and disappears on cancellation or process exit.
  captureAudio(id: string) {
    if (!this.preferences.keepAudio || this.preferences.retention === 'session') return
    const push = this.db.prepare('INSERT INTO capture_audio VALUES (?,?,?)')
    return new WaveRecording({
      write: (index, pcm) => {
        push.run(id, index, pcm)
      },
      clear: () => {
        this.db.prepare('DELETE FROM capture_audio WHERE entry=?').run(id)
      },
    })
  }

  private replace(item: Entry) {
    const cached = this.memory.get(item.id)
    if (cached) cached.entry = item
    else this.db.prepare('UPDATE entries SET data = ? WHERE id = ?').run(JSON.stringify(item), item.id)
    return item
  }

  edit(id: string, input: unknown) {
    return this.replace({ ...this.get(id), ...editSchema.parse(input) })
  }

  reprocess(id: string, text: string, mode: string, cleanupMs: number, formatter?: string) {
    return this.replace({ ...this.get(id), text, mode, cleanupMs, formatter })
  }

  deleteAudio() {
    this.db.exec(
      `BEGIN;
      DELETE FROM audio_blocks;
      UPDATE entries SET audio = NULL, data = json_set(data, '$.audio', json('false')) WHERE audio IS NOT NULL;
      COMMIT;`,
    )
    this.reclaim(true)
  }

  delete(ids: string[]) {
    const remove = this.db.prepare('DELETE FROM entries WHERE id = ?')
    this.db.exec('BEGIN')
    try {
      for (const id of ids) remove.run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    for (const id of ids) this.memory.delete(id)
    this.reclaim(true)
  }

  close() {
    clearTimeout(this.trim)
    this.memory.clear()
    this.db.close()
  }
}
