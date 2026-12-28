import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronLeft,
  CircleCheck,
  CircleX,
  ClipboardCopy,
  Copy,
  Download,
  FileAudio,
  FileText,
  Info,
  Laptop,
  LoaderCircle,
  Mail,
  MessageSquare,
  Mic,
  Notebook,
  Pause,
  PencilLine,
  Play,
  RotateCcw,
  Search,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react'
import type { Entry } from '../shared/api.js'
import { activeMode } from '../shared/preferences.js'
import type { Transcript } from '../recognition/index.js'
import { formatterName, S1_ID, S1_NAME } from '../shared/normalizer.js'
import { client, useView } from './client.js'
import { IconButton, Keys, ModeIcon, PaneTitle, SearchBox, Segmented, Sheet } from './components.js'
import { Activity } from './recorder.js'
import { countWords, duration, fileSize, groupByDay, saveFile, statistics, when } from './utils.js'

export function ModelStrip() {
  const { preferences: p, downloads } = useView()
  const model = client.activeModel
  const progress = downloads[model.id]
  const mode = activeMode(p)
  return (
    <section className="model-strip group">
      <button className="mode-link" title="Change mode" onClick={() => client.open('modes')}>
        <ModeIcon mode={mode} size={14} />
        <strong className="ellipsis">{mode.name}</strong>
        <ChevronDown size={12} />
      </button>
      <button
        className="model-link"
        title={
          mode.languageModel === S1_ID && mode.cleanup
            ? model.name + ' · ' + S1_NAME + ' · On device'
            : 'Choose voice model'
        }
        onClick={() => client.settings('Models', model.id)}
      >
        <span className="ellipsis">{model.name}</span>
        <span className="model-location">
          <i className={'dot ' + (model.installed ? 'ready' : '')} />
          {mode.languageModel && mode.cleanup
            ? mode.languageModel === S1_ID
              ? 'On device · S1-mini'
              : 'On device + Ollama'
            : 'On device'}
        </span>
      </button>
      <div className="spacer" />
      {progress ? (
        <div className="progress-info">
          <progress value={progress.received} max={progress.total} />
          <span>{Math.floor((progress.received / progress.total) * 100)}%</span>
          <IconButton
            label="Cancel download"
            icon={CircleX}
            onClick={() => client.api.stopDownload(model.id)}
          />
        </div>
      ) : model.installed ? (
        <button className="pill" onClick={() => client.settings('Models')}>
          Models
        </button>
      ) : (
        <button className="pill" onClick={() => void client.download(model.id)}>
          <Download size={12} />
          Download · {fileSize(model.size)}
        </button>
      )}
    </section>
  )
}

function Summary({ entries }: { entries: Entry[] }) {
  const { preferences: p, devices, platform, desktop } = useView()
  const stats = useMemo(() => statistics(entries), [entries])
  const microphone = devices.find((d) => d.deviceId === (p.microphone || 'default'))
  const label =
    microphone?.label.replace(/^Default - /, '') || (p.microphone ? 'Check input' : 'System default')
  return (
    <>
      <section className="overview group">
        <button
          onClick={() => client.settings('Shortcuts')}
          title={desktop.shortcut ? 'Global shortcut' : 'Available inside the app'}
        >
          <span className="quiet">Shortcut{p.shortcut && !desktop.shortcut ? ' · In app' : ''}</span>
          <span>
            {p.shortcut ? (
              <>
                {p.trigger === 'toggle' ? 'Press' : 'Hold'}{' '}
                <Keys shortcut={p.shortcut} mac={platform === 'darwin'} />
                {p.shortcut.split('+').length < 3 ? ' to talk' : ''}
              </>
            ) : (
              <>Set shortcut</>
            )}
          </span>
        </button>
        <button onClick={() => client.open('microphone')} title={label}>
          <span className="quiet">Microphone</span>
          <span>
            <Laptop size={16} />
            <span className="ellipsis">{label}</span>
          </span>
        </button>
        <button onClick={() => client.open('stats')}>
          <span className="quiet">Stats</span>
          <span className="summary-stats">
            <span>
              <strong>{stats.words.toLocaleString()}</strong> words
            </span>
            <span>
              <strong>{stats.wpm}</strong> WPM
            </span>
          </span>
        </button>
      </section>
      <ModelStrip />
    </>
  )
}

export function VoiceIllustration() {
  return (
    <svg
      className="voice-illustration"
      aria-hidden="true"
      width="188"
      height="76"
      viewBox="0 0 188 76"
      fill="none"
    >
      <defs>
        <linearGradient id="wave" x1="0" x2="1" y1="0" y2="0">
          <stop stopColor="#4a8dff" />
          <stop offset=".48" stopColor="#86c8ff" />
          <stop offset="1" stopColor="#5483ff" />
        </linearGradient>
      </defs>
      <g stroke="url(#wave)" strokeWidth="3" strokeLinecap="round">
        <path d="M37 37v2 M43 35v6 M49 32v12 M55 25v26 M61 30v16 M67 34v8 M73 29v18 M79 21v34 M85 13v50 M91 7v62 M97 18v40 M103 25v26 M109 34v8 M115 29v18 M121 23v30 M127 28v20 M133 32v12 M139 35v6 M145 37v2" />
      </g>
      {Array.from({ length: 6 }, (_, i) => (
        <g key={i} fill="currentColor" opacity={0.1 + i * 0.07}>
          <circle cx={1 + i * 6} cy={38} r={1.4} />
          <circle cx={181 - i * 6} cy={38} r={1.4} />
        </g>
      ))}
    </svg>
  )
}

function FirstDictation() {
  const { downloads, preferences, platform } = useView()
  const model = client.activeModel
  const ready = model.installed
  const loading = downloads[model.id]
  return (
    <div className="empty">
      <VoiceIllustration />
      <h2>{ready ? 'Ready to dictate' : loading ? 'Downloading ' + model.name : 'Start dictating'}</h2>
      <p>
        {ready ? (
          preferences.shortcut ? (
            <>
              {preferences.trigger === 'toggle' ? 'Press' : 'Hold'}{' '}
              <Keys shortcut={preferences.shortcut} mac={platform === 'darwin'} /> or click the
              microphone.
            </>
          ) : (
            'Click the microphone to start your first dictation.'
          )
        ) : loading ? (
          'Your first dictation will appear here.'
        ) : (
          'Download a voice model to turn speech into text on this device.'
        )}
      </p>
      {loading ? (
        <progress value={loading.received} max={loading.total} />
      ) : (
        <div className="line">
          <button
            className="pill primary prominent"
            onClick={() => (ready ? void client.capture.start() : void client.download(model.id))}
          >
            {ready ? (
              <>
                <Mic size={15} />
                Start recording
              </>
            ) : (
              <>
                <Download size={15} />
                Download {model.name}
              </>
            )}
          </button>
          <button
            className="pill prominent"
            onClick={() => (ready ? client.chooseFile() : client.settings('Models'))}
          >
            {ready ? 'Transcribe file' : 'Browse models'}
          </button>
        </div>
      )}
    </div>
  )
}

export function Home() {
  const { entries, selected, searching } = useView()
  const [query, setQuery] = useState('')
  const [bulk, setBulk] = useState<string[] | null>(null)
  const [info, setInfo] = useState<string>()
  const [scrolled, setScrolled] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const dictations = useMemo(() => entries.filter((e) => e.kind !== 'meeting'), [entries])
  const filtered = useMemo(() => {
    const key = query.toLocaleLowerCase().trim()
    return !key
      ? dictations
      : dictations.filter((entry) =>
          [entry.text, entry.raw, entry.app, entry.mode, entry.title].some((t) =>
            t.toLocaleLowerCase().includes(key),
          ),
        )
  }, [query, dictations])
  const [limit, setLimit] = useState(60)
  useEffect(() => {
    if (!searching) setQuery('')
  }, [searching])
  useEffect(() => {
    if (selected === dictations[0]?.id) scroll.current?.scrollTo({ top: 0 })
  }, [dictations, selected])
  function closeSearch() {
    client.patch({ searching: false })
    setQuery('')
    scroll.current?.scrollTo({ top: 0 })
  }
  function toggle(entry: Entry) {
    if (bulk)
      setBulk(bulk.includes(entry.id) ? bulk.filter((id) => id !== entry.id) : [...bulk, entry.id])
    else client.patch({ selected: selected === entry.id ? undefined : entry.id })
  }
  const inspected = info ? entries.find((e) => e.id === info) : undefined
  return (
    <>
      <PaneTitle
        actions={
          <>
            {!searching && !!dictations.length && (
              <IconButton
                icon={Search}
                label="Search history"
                onClick={() => client.patch({ searching: true })}
              />
            )}
            <IconButton icon={SquarePen} label="New draft" onClick={() => client.open('draft')} />
            <IconButton
              icon={FileAudio}
              label="Transcribe file"
              disabled={!!client.live}
              onClick={() => client.chooseFile()}
            />
            <IconButton
              icon={Mic}
              className="record-icon"
              label="Start dictation"
              disabled={!!client.live}
              onClick={() => void client.capture.start()}
            />
          </>
        }
      >
        {scrolled && <IconButton label="Back to Dictation" icon={ChevronLeft} onClick={closeSearch} />}
        {searching ? (
          <SearchBox
            value={query}
            onChange={setQuery}
            placeholder="Search history"
            onClose={closeSearch}
          />
        ) : scrolled ? (
          'History'
        ) : (
          'Dictation'
        )}
      </PaneTitle>
      <div
        className="scroll home"
        ref={scroll}
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 116)}
      >
        {!searching && <Summary entries={dictations} />}
        <div className="section-title">
          <h2>Dictations</h2>
          {!!filtered.length && (
            <button className="text-button quiet" onClick={() => setBulk(bulk ? null : [])}>
              {bulk ? 'Done' : 'Select'}
            </button>
          )}
        </div>
        {client.live && client.state.dialog !== 'draft' && <Activity />}
        {bulk && (
          <div className="selection-bar group">
            <button
              className="text-button"
              onClick={() => setBulk(bulk.length === filtered.length ? [] : filtered.map((e) => e.id))}
            >
              {bulk.length === filtered.length ? 'Deselect all' : 'Select all'}
            </button>
            <span>{bulk.length} selected</span>
            <div className="spacer" />
            <button
              className="text-button"
              disabled={!bulk.length}
              onClick={() =>
                saveFile(
                  filtered
                    .filter((e) => bulk.includes(e.id))
                    .map((e) => e.text)
                    .join('\n\n'),
                  'text/plain',
                  'Dictations.txt',
                )
              }
            >
              Export
            </button>
            <button
              className="pill danger"
              disabled={!bulk.length}
              onClick={() =>
                client.confirm(
                  'Delete selected dictations?',
                  'The text and any saved audio will be removed from this device.',
                  'Delete',
                  () => {
                    void client.remove(bulk)
                    setBulk(null)
                  },
                )
              }
            >
              Delete
            </button>
          </div>
        )}
        {!filtered.length &&
          !client.live &&
          (query ? (
            <div className="empty">
              <Search size={28} />
              <h2>No matches</h2>
              <button className="text-button" onClick={closeSearch}>
                Clear search
              </button>
            </div>
          ) : (
            <FirstDictation />
          ))}
        {groupByDay(filtered.slice(0, limit)).map(([label, rows]) => (
          <section className="day-group" key={label}>
            <h3>{label}</h3>
            {rows.map((entry) => (
              <article
                key={entry.id}
                className={
                  'entry group ' +
                  (selected === entry.id && !bulk ? 'expanded' : '') +
                  (bulk?.includes(entry.id) ? ' chosen' : '')
                }
                onContextMenu={(e) => {
                  e.preventDefault()
                  setBulk([entry.id])
                }}
              >
                {selected === entry.id && !bulk ? (
                  <EntryContents
                    entry={entry}
                    onInfo={() => setInfo(entry.id)}
                    onClose={() => toggle(entry)}
                  />
                ) : (
                  <>
                    <button type="button" className="entry-face" onClick={() => toggle(entry)}>
                      {bulk && (
                        <span className="check-box">
                          {bulk.includes(entry.id) && <Check size={12} />}
                        </span>
                      )}
                      <span className="entry-preview" dir="auto">
                        {entry.text}
                      </span>
                      <Metadata entry={entry} />
                    </button>
                    {!bulk && (
                      <IconButton
                        icon={Copy}
                        label="Copy transcript"
                        className="hover-action"
                        onClick={() => void client.copy(entry.text)}
                      />
                    )}
                  </>
                )}
              </article>
            ))}
          </section>
        ))}
        {limit < filtered.length && (
          <button className="pill more" onClick={() => setLimit(limit + 60)}>
            Show more
          </button>
        )}
      </div>
      {inspected && <Inspector entry={inspected} close={() => setInfo(undefined)} />}
    </>
  )
}

function Metadata({ entry }: { entry: Entry }) {
  const name = entry.title || entry.app || 'Dictation'
  const Icon =
    entry.kind === 'file'
      ? FileText
      : /mail/i.test(name)
        ? Mail
        : /message|slack/i.test(name)
          ? MessageSquare
          : /note/i.test(name)
            ? Notebook
            : AudioLines
  return (
    <span className="metadata">
      <span className={'entry-icon ' + entry.kind}>
        <Icon size={9} strokeWidth={2.5} />
      </span>
      <span className="ellipsis">{name}</span>
      <span className="separator">·</span>
      <time title={new Date(entry.created).toLocaleString()}>{when(entry.created)}</time>
    </span>
  )
}

export function AudioPlayer({ entry }: { entry: Entry }) {
  const ref = useRef<HTMLAudioElement>(null)
  const [wave, setWave] = useState<number[]>([])
  const [current, seek] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    let url = ''
    let closed = false
    const node = ref.current!
    void client.api
      .audio(entry.id)
      .then((bytes) => {
        if (closed) return
        const samples = new Int16Array(bytes.buffer, bytes.byteOffset + 44, (bytes.byteLength - 44) / 2)
        const block = Math.max(1, Math.floor(samples.length / 192))
        setWave(
          Array.from({ length: 192 }, (_, i) => {
            let max = 0
            for (let j = 0; j < block; j += Math.max(1, Math.floor(block / 400)))
              max = Math.max(max, Math.abs(samples[i * block + j] || 0))
            return Math.max(0.06, Math.sqrt(max / 32768))
          }),
        )
        url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }))
        node.src = url
      })
      .catch(() => setError(true))
    return () => {
      closed = true
      node.pause()
      if (url) URL.revokeObjectURL(url)
    }
  }, [entry.id])
  if (error) return <p className="quiet">Recording unavailable</p>
  return (
    <div className="audio-player">
      <audio
        ref={ref}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => seek(0)}
        onTimeUpdate={(e) => seek(e.currentTarget.currentTime)}
      />
      <IconButton
        icon={playing ? Pause : Play}
        label={playing ? 'Pause audio' : 'Play audio'}
        size={13}
        disabled={!wave.length}
        onClick={() => {
          const node = ref.current!
          if (playing) node.pause()
          else void node.play().catch(() => setError(true))
        }}
      />
      <div className="audio-seek">
        {wave.map((n, i) => (
          <i
            key={i}
            className={i / wave.length < current / entry.duration ? 'played' : ''}
            style={{ height: n * 100 + '%' }}
          />
        ))}
        <input
          aria-label="Seek"
          type="range"
          min={0}
          max={Math.max(entry.duration, 0.01)}
          step=".01"
          value={current}
          onChange={(e) => {
            ref.current!.currentTime = Number(e.target.value)
            seek(Number(e.target.value))
          }}
        />
      </div>
      <time>{duration(playing ? current : entry.duration)}</time>
    </div>
  )
}

export function EntryContents({
  entry,
  onInfo,
  onClose,
}: {
  entry: Entry
  onInfo: () => void
  onClose: () => void
}) {
  const { preferences: p } = useView()
  const [raw, setRaw] = useState(false)
  const [draft, setDraft] = useState<string>()
  const [processing, setProcessing] = useState(false)
  const text = raw ? entry.raw : entry.text
  async function process(mode: string) {
    setProcessing(true)
    try {
      client.replace(await client.api.reprocess(entry.id, mode))
      setRaw(false)
      client.toast('Processed with ' + p.modes.find((m) => m.id === mode)?.name)
    } catch (error) {
      client.error(error)
    } finally {
      setProcessing(false)
    }
  }
  return (
    <>
      <div className="expanded-text">
        {draft === undefined ? (
          <p dir="auto">{text}</p>
        ) : (
          <textarea
            aria-label="Edit transcript"
            rows={Math.min(12, Math.max(3, Math.ceil(draft.length / 70)))}
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        )}
        <IconButton icon={X} label="Collapse" size={13} onClick={onClose} />
      </div>
      {entry.audio && <AudioPlayer entry={entry} />}
      <div className="entry-footer">
        <Metadata entry={entry} />
        {draft === undefined ? (
          <>
            {entry.text !== entry.raw && (
              <Segmented
                label="Transcript version"
                value={raw ? 'raw' : 'formatted'}
                options={[
                  { id: 'formatted', label: 'Formatted' },
                  { id: 'raw', label: 'Original' },
                ]}
                onChange={(v) => setRaw(v === 'raw')}
              />
            )}
            <div className="spacer" />
            <IconButton
              icon={Trash2}
              label="Delete"
              className="remove"
              onClick={() =>
                client.confirm(
                  'Delete this transcript?',
                  'This also removes any saved audio.',
                  'Delete',
                  () => void client.remove([entry.id]),
                )
              }
            />
            <span className="reprocess" title="Process original transcript again">
              {processing ? <LoaderCircle size={15} className="spin" /> : <RotateCcw size={15} />}
              <select
                aria-label="Process again"
                disabled={processing}
                value=""
                onChange={(e) => void process(e.target.value)}
              >
                <option disabled value="">
                  Process again
                </option>
                {p.modes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.languageModel && m.cleanup ? ' · ' + formatterName(m.languageModel) : ''}
                  </option>
                ))}
              </select>
            </span>
            <IconButton icon={PencilLine} label="Edit" onClick={() => setDraft(text)} />
            <IconButton icon={Info} label="Recording info" onClick={onInfo} />
            <IconButton icon={Copy} label="Copy transcript" onClick={() => void client.copy(text)} />
          </>
        ) : (
          <>
            <div className="spacer" />
            <button className="pill" onClick={() => setDraft(undefined)}>
              Cancel
            </button>
            <button
              className="pill primary"
              disabled={!draft.trim()}
              onClick={async () => {
                if (await client.edit(entry.id, { text: draft })) {
                  setRaw(false)
                  setDraft(undefined)
                }
              }}
            >
              Save
            </button>
          </>
        )}
      </div>
    </>
  )
}

export function Inspector({ entry, close }: { entry: Entry; close: () => void }) {
  const [detail, setDetail] = useState<Transcript>()
  const { preferences } = useView()
  const mode = activeMode(preferences)
  const model = client.activeModel
  function transcribeAgain() {
    if (!model.installed) {
      client.settings('Models', model.id)
      return
    }
    const destination =
      mode.languageModel && mode.cleanup
        ? ' with formatting by ' + formatterName(mode.languageModel)
        : ''
    client.confirm(
      'Transcribe recording again?',
      'Create a separate transcript using ' +
        model.name +
        ' in ' +
        mode.name +
        ' mode' +
        destination +
        '. The original stays in your library.',
      'Transcribe',
      async () => {
        try {
          const bytes = await client.api.audio(entry.id)
          if (client.live) {
            client.toast('Finish the current recording first.')
            return
          }
          close()
          const file = new File([new Uint8Array(bytes)], 'Recording.wav', { type: 'audio/wav' })
          const title = (entry.title || entry.app || 'Dictation').slice(0, 480) + ' (copy)'
          void client.capture.start({ file, title, kind: entry.kind === 'meeting' ? 'meeting' : 'file' })
        } catch (error) {
          client.error(error)
        }
      },
      false,
    )
  }
  useEffect(() => {
    void client.api
      .details(entry.id)
      .then(setDetail)
      .catch(() => {})
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [entry.id, close])
  const total = entry.voiceMs + entry.cleanupMs
  const first = (entry.voiceMs / Math.max(1, total)) * 100
  return (
    <div className="drawer-background" onClick={close}>
      <aside className="drawer" aria-label="Recording info" onClick={(e) => e.stopPropagation()}>
        <header>
          <IconButton icon={ChevronLeft} label="Close info" onClick={close} />
          <h2>Recording info</h2>
        </header>
        <div className="scroll">
          <p>{new Date(entry.created).toLocaleString()}</p>
          <dl>
            {Object.entries({
              Mode: entry.mode,
              'Voice model': entry.model,
              ...(entry.formatter ? { 'Language model': entry.formatter } : {}),
              Language: entry.language === 'auto' ? 'Auto' : entry.language,
              Duration: duration(entry.duration),
              Words: countWords(entry.text),
              Audio: entry.audio ? 'Saved on device' : 'Not saved',
            }).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {entry.audio && (
            <button className="pill wide" disabled={!!client.live} onClick={transcribeAgain}>
              <RotateCcw size={13} />
              Transcribe again
            </button>
          )}
          <h3>Final processing</h3>
          <div className="group timing">
            <div>
              <span>Voice</span>
              <strong>{entry.voiceMs} ms</strong>
            </div>
            <i style={{ width: Math.max(1, first) + '%' }} />
            <div>
              <span>Formatting</span>
              <strong>{entry.cleanupMs} ms</strong>
            </div>
            <i
              className="language"
              style={{ marginLeft: Math.min(99, first) + '%', width: Math.max(1, 100 - first) + '%' }}
            />
            <div>
              <strong>Total</strong>
              <strong>{total} ms</strong>
            </div>
          </div>
          {!!detail?.segments?.some((s) => s.startMs !== undefined) && (
            <>
              <h3>Segments</h3>
              {detail.segments.map((s, i) => (
                <p key={i}>
                  {s.startMs !== undefined && <time>{duration(s.startMs / 1000)} </time>}
                  {s.text}
                </p>
              ))}
            </>
          )}
        </div>
        <footer>
          <button className="pill" onClick={() => saveFile(entry.text, 'text/plain', 'Transcript.txt')}>
            <Download size={13} />
            Text
          </button>
          <button
            className="pill"
            disabled={!detail}
            onClick={() =>
              saveFile(JSON.stringify(detail, null, 2), 'application/json', 'Recognition.json')
            }
          >
            Raw JSON
          </button>
          {entry.audio && (
            <button
              className="pill"
              onClick={() =>
                void client.api
                  .audio(entry.id)
                  .then((data) => saveFile(new Uint8Array(data), 'audio/wav', 'Recording.wav'))
                  .catch((e) => client.error(e))
              }
            >
              WAV
            </button>
          )}
        </footer>
      </aside>
    </div>
  )
}

export function Stats() {
  const { entries } = useView()
  const { words, seconds, wpm } = statistics(entries)
  const total = entries.filter((e) => e.kind === 'dictation').length
  const lastWeek = Array.from({ length: 7 }, (_, i) => {
    const date = new Date()
    date.setDate(date.getDate() + i - 6)
    return {
      day: date.toLocaleDateString(undefined, { weekday: 'short' }),
      words: statistics(
        entries.filter((e) => new Date(e.created).toDateString() === date.toDateString()),
      ).words,
    }
  })
  const max = Math.max(1, ...lastWeek.map((d) => d.words))
  const saved = Math.max(0, Math.round(words / 40 - seconds / 60))
  return (
    <Sheet title="Stats">
      <div className="stats-summary">
        <div>
          <strong>{words.toLocaleString()}</strong>Words
        </div>
        <div>
          <strong>{wpm}</strong>Words per minute
        </div>
        <div>
          <strong>{duration(seconds)}</strong>Speaking time
        </div>
      </div>
      <h3>Last seven days</h3>
      <div className="chart group">
        {lastWeek.map((d) => (
          <div key={d.day}>
            <span>{d.words}</span>
            <i style={{ height: Math.max(2, (94 * d.words) / max) }} />
            {d.day}
          </div>
        ))}
      </div>
      <p className="quiet">
        {total} saved dictation{total === 1 ? '' : 's'} · About {saved} min saved compared with typing at
        40 WPM.
      </p>
      <footer>
        <button
          className="pill"
          onClick={() => void client.copy(words + ' words dictated at ' + wpm + ' WPM.')}
        >
          <ClipboardCopy size={14} />
          Copy stats
        </button>
        <button className="pill primary" onClick={() => client.dismiss()}>
          <CircleCheck size={14} />
          Done
        </button>
      </footer>
    </Sheet>
  )
}
