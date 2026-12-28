import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  AudioLines,
  BookText,
  CalendarDays,
  Check,
  CircleHelp,
  Copy,
  Gift,
  Keyboard,
  LockKeyhole,
  MessageSquareMore,
  Mic,
  Minus,
  Pause,
  Settings as SettingsIcon,
  ShieldCheck,
  Sparkles,
  Square,
  X,
  type LucideIcon,
} from 'lucide-react'
import { client, type Screen, useView, useLive } from './client.js'
import { IconButton, Keys, Segmented, Sheet, Wordmark } from './components.js'
import { Home, Stats } from './history.js'
import { Meetings, NewMeeting } from './meetings.js'
import { Modes, ModePicker } from './modes.js'
import { Vocabulary } from './vocabulary.js'
import { Microphones, MicrophoneTest, Settings } from './settings.js'
import { Activity } from './recorder.js'
import { duration } from './utils.js'

const pages: Record<Screen, { name: string; icon: LucideIcon; Content: () => React.JSX.Element }> = {
  home: { name: 'Dictation', icon: AudioLines, Content: Home },
  dictate: { name: 'Dictation modes', icon: MessageSquareMore, Content: Modes },
  meetings: { name: 'Meeting recorder', icon: CalendarDays, Content: Meetings },
  vocabulary: { name: 'Vocabulary', icon: BookText, Content: Vocabulary },
}

function TrafficLights() {
  const { platform } = useView()
  return (
    <div className="traffic">
      {platform !== 'darwin' && (
        <>
          <button
            className="close"
            title="Close"
            aria-label="Close window"
            onClick={() => client.api.window('hide')}
          >
            <X size={9} />
          </button>
          <button
            className="minimize"
            title="Minimize"
            aria-label="Minimize"
            onClick={() => client.api.window('minimize')}
          >
            <Minus size={9} />
          </button>
        </>
      )}
    </div>
  )
}

function MicIndicator() {
  const live = useLive()
  if (!live) return null
  return (
    <div className="sidebar-mic">
      <button title="Show recording window" onClick={() => client.capture.display('classic')}>
        {live.phase === 'recording' && !live.paused ? (
          <i className="live-dot" />
        ) : live.paused ? (
          <Pause size={13} />
        ) : (
          <AudioLines size={13} />
        )}
        {live.paused
          ? 'Paused'
          : live.phase === 'recording'
            ? duration(live.elapsed)
            : live.phase === 'preparing'
              ? 'Starting'
              : 'Working…'}
      </button>
      <div className="spacer" />
      {live.phase === 'recording' && (
        <IconButton
          icon={Square}
          size={12}
          label="Stop recording"
          onClick={() => void client.capture.stop()}
        />
      )}
      <IconButton icon={X} size={12} label="Cancel recording" onClick={() => client.capture.cancel()} />
    </div>
  )
}

function Sidebar() {
  const { screen, preferences: p } = useView()
  const unseen = !p.seenTips.includes('release-1')
  return (
    <aside className="sidebar">
      <TrafficLights />
      <nav aria-label="Primary">
        {(['home', 'meetings'] as const).map((id) => {
          const { name, icon: Icon } = pages[id]
          return (
            <button
              key={id}
              className={'nav-row ' + id + '-nav'}
              aria-current={
                screen === id || (id === 'home' && (screen === 'dictate' || screen === 'vocabulary'))
                  ? 'page'
                  : undefined
              }
              onClick={() => client.screen(id)}
            >
              <span className="badge">
                <Icon size={12} strokeWidth={2.35} />
              </span>
              {name}
            </button>
          )
        })}
      </nav>
      <div className="spacer" />
      <MicIndicator />
      <nav className="utilities" aria-label="Utilities">
        <button className="nav-row" onClick={() => client.open('help')}>
          <CircleHelp size={15} />
          Help
        </button>
        <button className="nav-row" onClick={() => client.settings()}>
          <SettingsIcon size={15} />
          Settings
        </button>
        <button
          className={'nav-row news ' + (unseen ? 'unseen' : '')}
          onClick={() => {
            if (unseen) void client.update({ seenTips: [...p.seenTips, 'release-1'] })
            client.open('whats-new')
          }}
        >
          <Gift size={15} />
          What’s new{unseen && <span className="counter">3</span>}
        </button>
      </nav>
      <Wordmark />
    </aside>
  )
}

let draftText = ''
function Draft() {
  const ref = useRef<HTMLTextAreaElement>(null)
  const { preferences: p, platform } = useView()
  const [text, setText] = useState(draftText)
  return (
    <Sheet title="Draft" className="draft">
      <p className="quiet">
        Place the cursor, then {p.trigger === 'toggle' ? 'press' : 'hold'}{' '}
        <Keys shortcut={p.shortcut} mac={platform === 'darwin'} /> to dictate here.
      </p>
      <textarea
        data-autofocus
        data-dictation-target
        aria-label="Draft text"
        dir="auto"
        ref={ref}
        value={text}
        onChange={(event) => {
          draftText = event.target.value
          setText(draftText)
        }}
        placeholder="Type or dictate…"
      />
      {client.live && <Activity inline />}
      <footer>
        <button
          className="pill"
          onClick={() => {
            draftText = ''
            setText('')
            ref.current?.focus()
          }}
        >
          Clear
        </button>
        <div className="spacer" />
        <button className="pill" disabled={!text} onClick={() => void client.copy(text)}>
          <Copy size={13} />
          Copy
        </button>
        <button
          className="pill primary"
          disabled={!!client.live}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            ref.current?.focus()
            void client.capture.start()
          }}
        >
          <Mic size={13} />
          Dictate
        </button>
      </footer>
    </Sheet>
  )
}

function Review() {
  const { review } = useView()
  const [raw, setRaw] = useState(false)
  const [edited, setEdited] = useState(review?.entry.text || '')
  if (!review) return null
  const { entry, warning } = review
  return (
    <Sheet title="Review transcript" className="draft">
      <p className="quiet">{warning || 'Your transcript is ready to copy. No text was inserted.'}</p>
      {entry.raw !== edited && (
        <Segmented
          label="Version"
          value={raw ? 'raw' : 'formatted'}
          options={[
            { id: 'formatted', label: 'Formatted' },
            { id: 'raw', label: 'Original' },
          ]}
          onChange={(v) => setRaw(v === 'raw')}
        />
      )}
      <textarea
        aria-label="Review transcript"
        dir="auto"
        readOnly={raw}
        value={raw ? entry.raw : edited}
        onChange={(e) => setEdited(e.target.value)}
      />
      <footer>
        <button className="pill" onClick={() => client.dismiss()}>
          Close
        </button>
        <div className="spacer" />
        {!raw && edited !== entry.text && (
          <button
            className="pill"
            onClick={async () => {
              if (await client.edit(entry.id, { text: edited })) client.dismiss()
            }}
          >
            Save edit
          </button>
        )}
        <button
          className="pill primary"
          onClick={async () => {
            if (await client.copy(raw ? entry.raw : edited)) client.dismiss()
          }}
        >
          <Copy size={14} />
          Copy
        </button>
      </footer>
    </Sheet>
  )
}

function Details({ news = false }: { news?: boolean }) {
  const { preferences: p, platform, version } = useView()
  return (
    <Sheet title={news ? 'What’s new' : 'Help'} className="guide">
      {news ? (
        <>
          <h3>Tess Voice · {version}</h3>
          <section>
            <AudioLines />
            <div>
              <strong>On-device transcription</strong>
              <p>Choose from seven downloadable voice models and see text while you speak.</p>
            </div>
          </section>
          <section>
            <Sparkles />
            <div>
              <strong>Personal modes</strong>
              <p>
                Set a format for each app, add vocabulary and compare the result with your original
                transcript.
              </p>
            </div>
          </section>
          <section>
            <CalendarDays />
            <div>
              <strong>Meeting notes</strong>
              <p>
                Import a recording or record from your microphone, then edit the transcript beside your
                notes.
              </p>
            </div>
          </section>
        </>
      ) : (
        <>
          <section>
            <ArrowDownToLine />
            <div>
              <strong>Choose a voice model</strong>
              <p>
                Download a model in Dictation. Moonshine is compact and works in English. Whisper
                supports multiple languages.
              </p>
              <button className="text-button blue" onClick={() => client.settings('Models')}>
                Open model library
              </button>
            </div>
          </section>
          <section>
            <Keyboard />
            <div>
              <strong>Dictate anywhere</strong>
              <p>
                Focus an editable field. {p.trigger === 'toggle' ? 'Press' : 'Hold'}{' '}
                <Keys shortcut={p.shortcut} mac={platform === 'darwin'} /> to record.{' '}
                {p.trigger === 'toggle' ? 'Press again' : 'Release'} to finish. Escape cancels. If we
                can’t verify the cursor, you’ll get a draft to review.
              </p>
              <button className="text-button blue" onClick={() => client.settings('Shortcuts')}>
                Check shortcuts
              </button>
            </div>
          </section>
          <section>
            <ShieldCheck />
            <div>
              <strong>Keep control</strong>
              <p>
                Hiding the recorder keeps the microphone active. Stop from the sidebar or tray. Dictation
                never submits a message.
              </p>
            </div>
          </section>
          <section>
            <LockKeyhole />
            <div>
              <strong>Your recordings</strong>
              <p>
                Transcripts stay in local history. Audio is discarded unless you turn on playback in
                Application settings.
              </p>
              <button className="text-button blue" onClick={() => client.settings('Application')}>
                Manage history
              </button>
            </div>
          </section>
        </>
      )}
      <footer>
        <button className="pill primary" onClick={() => client.dismiss()}>
          Done
        </button>
      </footer>
    </Sheet>
  )
}

function Dialogs() {
  const { dialog, error, confirmation } = useView()
  switch (dialog) {
    case 'settings':
      return <Settings />
    case 'help':
      return <Details />
    case 'whats-new':
      return <Details news />
    case 'draft':
      return <Draft />
    case 'stats':
      return <Stats />
    case 'meeting':
      return <NewMeeting />
    case 'modes':
      return <ModePicker />
    case 'review':
      return <Review />
    case 'microphone':
      return (
        <Sheet title="Microphone">
          <Microphones list />
          <MicrophoneTest />
          <footer>
            <button className="pill" onClick={() => client.settings('Sound')}>
              Sound settings
            </button>
            <button className="pill primary" onClick={() => client.dismiss()}>
              Done
            </button>
          </footer>
        </Sheet>
      )
    case 'error':
      return (
        <Sheet title="Something went wrong">
          <p className="dialog-message">{error?.message}</p>
          <footer>
            <button className="pill" onClick={() => client.dismiss()}>
              Close
            </button>
            {error?.retry && (
              <button
                className="pill primary"
                onClick={() => {
                  client.dismiss()
                  error.retry?.()
                }}
              >
                Try again
              </button>
            )}
          </footer>
        </Sheet>
      )
    case 'confirm':
      return confirmation ? (
        <Sheet title={confirmation.title}>
          <p className="dialog-message">{confirmation.message}</p>
          <footer>
            <button className="pill" onClick={() => client.dismiss()}>
              Cancel
            </button>
            <button
              className={'pill ' + (confirmation.danger ? 'danger' : 'primary')}
              onClick={() => {
                client.dismiss()
                confirmation.action()
              }}
            >
              {confirmation.label}
            </button>
          </footer>
        </Sheet>
      ) : null
    default:
      return null
  }
}

export function App() {
  const { screen, platform, preferences, toast, dialog } = useView()
  const [dragging, setDragging] = useState(false)
  const Content = pages[screen].Content
  useEffect(() => {
    document.documentElement.dataset.platform = platform
    const system = matchMedia('(prefers-color-scheme: dark)')
    const refresh = () => {
      document.documentElement.dataset.theme =
        preferences.theme === 'auto' ? (system.matches ? 'dark' : 'light') : preferences.theme
    }
    refresh()
    system.addEventListener('change', refresh)
    return () => system.removeEventListener('change', refresh)
  }, [platform, preferences.theme])
  return (
    <main
      className="app-shell"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files') && !client.live && !dialog) {
          e.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.relatedTarget) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        const file = e.dataTransfer.files[0]
        if (file && !dialog && !client.live) client.import(file, screen === 'meetings')
      }}
    >
      <Sidebar />
      <section className="main-pane">
        <Content />
      </section>
      <input
        type="file"
        hidden
        aria-label="Audio or video file"
        accept="audio/*,video/*,.wav,.mp3,.m4a,.flac,.webm,.mov,.mp4"
        ref={(el) => {
          client.fileInput = el || undefined
        }}
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) client.import(file)
          e.target.value = ''
        }}
      />
      <Dialogs />
      {dragging && (
        <div className="drop-curtain">
          <ArrowDownToLine size={30} />
          Drop to transcribe {screen === 'meetings' ? 'as a meeting' : 'on this device'}
        </div>
      )}
      {!dialog && toast && (
        <div className="toast" role="status">
          <Check size={13} />
          {toast}
        </div>
      )}
    </main>
  )
}
