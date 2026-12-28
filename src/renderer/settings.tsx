import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  AudioLines,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleX,
  Cpu,
  Download,
  EyeOff,
  Headphones,
  Keyboard,
  Laptop,
  Mic,
  Monitor,
  Moon,
  RotateCcw,
  Search,
  Settings2,
  Square,
  Star,
  Trash2,
  Type,
  Volume2,
  X,
} from 'lucide-react'
import type { ModelStatus } from '../recognition/index.js'
import { releaseFor } from '../recognition/models.js'
import { defaultPreferences, type Preferences } from '../shared/preferences.js'
import { client, useView, type SettingsTab } from './client.js'
import { IconButton, Keys, Row, SearchBox, Select, Sheet, Switch } from './components.js'
import { chime, level, openMicrophone, type Microphone } from './audio.js'
import { errorText, fileSize, keyName } from './utils.js'

export function Microphones({ list = false }: { list?: boolean }) {
  const { devices, preferences: p } = useView()
  const available = devices.filter((d) => d.deviceId && d.deviceId !== 'default')
  const labels = [{ deviceId: '', label: 'System default' }, ...available]
  if (p.microphone && !available.some((d) => d.deviceId === p.microphone))
    labels.push({ deviceId: p.microphone, label: 'Unavailable microphone' })
  return list ? (
    <div className="mic-list">
      {labels.map((d, i) => (
        <button
          key={d.deviceId}
          className="line"
          aria-pressed={p.microphone === d.deviceId}
          onClick={() => {
            void client.update({ microphone: d.deviceId })
          }}
        >
          {i ? <Mic size={16} /> : <Laptop size={16} />}
          <span className="ellipsis">{d.label || 'Microphone ' + i}</span>
          <div className="spacer" />
          {p.microphone === d.deviceId && <Check size={15} />}
        </button>
      ))}
    </div>
  ) : (
    <Select
      aria-label="Microphone"
      value={p.microphone}
      onChange={(event) => void client.update({ microphone: event.target.value })}
    >
      {labels.map((d, i) => (
        <option key={d.deviceId} value={d.deviceId}>
          {d.label || 'Microphone ' + i}
        </option>
      ))}
    </Select>
  )
}

export function MicrophoneTest() {
  const { preferences: p } = useView()
  const [testing, setTesting] = useState(false)
  const [volume, setVolume] = useState(0)
  const [error, setError] = useState('')
  const abort = useRef<AbortController | null>(null)
  function stop() {
    abort.current?.abort()
    abort.current = null
    setTesting(false)
    setVolume(0)
  }
  useEffect(() => {
    stop()
    return () => {
      abort.current?.abort()
      abort.current = null
    }
  }, [p.microphone, p.noiseSuppression, !!client.live])
  async function test() {
    const controller = new AbortController()
    abort.current = controller
    setTesting(true)
    setError('')
    let mic: Microphone
    try {
      mic = await openMicrophone(
        p,
        controller.signal,
        (pcm) => setVolume(level(pcm)),
        (message) => {
          stop()
          setError(message)
        },
      )
      if (controller.signal.aborted) {
        mic.discard()
        return
      }
      await client.devices()
      const timer = setTimeout(() => {
        if (abort.current === controller) stop()
      }, 10000)
      controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(errorText(e))
        stop()
      }
    }
  }
  return (
    <div className="mic-test">
      <div className="line">
        <button className="pill" disabled={!!client.live} onClick={testing ? stop : () => void test()}>
          {testing ? (
            <>
              <Square size={12} fill="currentColor" />
              Stop test
            </>
          ) : (
            <>
              <Mic size={13} />
              Test microphone
            </>
          )}
        </button>
        {testing ? (
          <>
            <i className="live-dot" />
            <progress max={1} value={volume} />
          </>
        ) : (
          <small>10 seconds · No recording saved</small>
        )}
      </div>
      {error && <p className="error-text">{error}</p>}
    </div>
  )
}

function Appearance() {
  const { preferences: p } = useView()
  return (
    <section className="group appearance">
      <Row label="Theme">
        <div className="previews">
          {(['auto', 'light', 'dark'] as const).map((key) => (
            <button
              key={key}
              aria-pressed={p.theme === key}
              onClick={() => void client.update({ theme: key })}
            >
              <span className={'theme-preview ' + key}>
                <i />
                <i />
              </span>
              {key === 'auto' ? 'Auto' : key === 'dark' ? 'Dark' : 'Light'}
            </button>
          ))}
        </div>
      </Row>
      <Row label="Recording window">
        <div className="previews">
          {(['classic', 'mini', 'none'] as const).map((key) => (
            <button
              key={key}
              aria-pressed={p.overlay === key}
              onClick={() => void client.update({ overlay: key })}
            >
              <span className={'window-preview ' + key}>
                {key === 'none' ? (
                  <EyeOff size={17} />
                ) : (
                  <span>
                    <AudioLines size={17} />
                  </span>
                )}
              </span>
              {key === 'classic' ? 'Classic' : key === 'mini' ? 'Mini' : 'None'}
            </button>
          ))}
        </div>
      </Row>
      <Row label="Live transcription" description="Show words as they change.">
        <Switch
          label="Live transcription"
          checked={p.realtime}
          onChange={(realtime) => void client.update({ realtime })}
        />
      </Row>
    </section>
  )
}

function Sound() {
  const { preferences: p } = useView()
  return (
    <>
      <section className="group">
        <Row label="Sound effects" description="Play a chime when recording starts and stops.">
          <Switch
            label="Sound effects"
            checked={p.soundEffects}
            onChange={(soundEffects) => {
              void client.update({ soundEffects })
              if (soundEffects) chime(true)
            }}
          />
        </Row>
      </section>
      <h3>Recording</h3>
      <section className="group">
        <Row label="Microphone">
          <Microphones />
        </Row>
        <Row label="Reduce background noise">
          <Switch
            label="Reduce background noise"
            checked={p.noiseSuppression}
            onChange={(noiseSuppression) => void client.update({ noiseSuppression })}
          />
        </Row>
        <MicrophoneTest />
      </section>
    </>
  )
}

function Shortcuts() {
  const { preferences: p, platform, desktop } = useView()
  const mac = platform === 'darwin'
  const [listening, setListening] = useState(false)
  const [help, setHelp] = useState('')
  function choose(shortcut: string) {
    setListening(false)
    setHelp('')
    void client.update({ shortcut })
  }
  useEffect(() => {
    if (!listening) return
    client.suspendShortcut(true)
    const listen = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setListening(false)
        setHelp('')
        return
      }
      if (e.key === 'Backspace') {
        choose('')
        return
      }
      if (['Meta', 'Alt', 'Shift', 'Control'].includes(e.key)) return
      const shortcut = keyName(e)
      if (!shortcut || (!e.altKey && !e.ctrlKey && !e.metaKey && !/^F\d+$/.test(e.code))) {
        setHelp('Hold Control, Option or Command with a letter, digit or Space.')
        return
      }
      choose(shortcut)
    }
    const lose = () => setListening(false)
    window.addEventListener('keydown', listen, true)
    window.addEventListener('blur', lose)
    return () => {
      window.removeEventListener('keydown', listen, true)
      window.removeEventListener('blur', lose)
      client.suspendShortcut(false)
    }
  }, [listening])
  const defaultKey = defaultPreferences(platform).shortcut
  return (
    <>
      <div className="group">
        <Row
          label="Recording shortcut"
          description={
            listening
              ? 'Esc cancels · Backspace clears'
              : p.shortcut
                ? desktop.shortcut
                  ? 'System-wide'
                  : 'Inside this app'
                : 'Off'
          }
        >
          <div className="line">
            <button
              className="pill shortcut-set"
              disabled={!!client.live}
              onClick={() => setListening(!listening)}
            >
              {listening ? (
                'Press shortcut…'
              ) : p.shortcut ? (
                <Keys shortcut={p.shortcut} mac={mac} />
              ) : (
                'Record shortcut'
              )}
            </button>
            {p.shortcut !== defaultKey && (
              <IconButton icon={RotateCcw} label="Reset shortcut" onClick={() => choose(defaultKey)} />
            )}
            {p.shortcut && <IconButton icon={X} label="Clear shortcut" onClick={() => choose('')} />}
          </div>
        </Row>
        {help && <p className="row-note">{help}</p>}
        {mac && (
          <Row label="Single-key shortcuts">
            <div className="line">
              {['RightCommand', 'RightOption', 'Fn'].map((key) => (
                <button key={key} className="pill" onClick={() => choose(key)}>
                  <Keys shortcut={key} />
                </button>
              ))}
            </div>
          </Row>
        )}
        <Row label="Recording behavior">
          <Select
            aria-label="Recording behavior"
            value={p.trigger}
            onChange={(e) => void client.update({ trigger: e.target.value as Preferences['trigger'] })}
          >
            <option value="hold">Push to talk</option>
            <option value="toggle">Toggle recording</option>
            <option value="auto">Tap or hold</option>
          </Select>
        </Row>
        <p className="row-note">
          {p.trigger === 'hold'
            ? 'Hold to record. Release to finish.'
            : p.trigger === 'toggle'
              ? 'Press once to record and again to finish.'
              : 'Tap to toggle recording or hold and release to finish.'}
        </p>
      </div>
      <h3>In the app</h3>
      <div className="group">
        <Row label="Cancel recording">
          <kbd>esc</kbd>
        </Row>
        <Row label="Change mode">
          <Keys shortcut="Alt+Shift+K" mac={mac} />
        </Row>
        <Row label="New draft">
          <Keys shortcut={(mac ? 'Command' : 'Control') + '+N'} mac={mac} />
        </Row>
        <Row label="Transcribe file">
          <Keys shortcut={(mac ? 'Command' : 'Control') + '+O'} mac={mac} />
        </Row>
      </div>
      {p.shortcut && !desktop.shortcut && !listening && (
        <div className="notice">
          {mac && !desktop.accessibility
            ? 'Allow Accessibility access for the global shortcut and insertion.'
            : platform === 'win32'
              ? 'Choose Toggle recording for the system-wide shortcut.'
              : 'System-wide shortcut unavailable. Try another shortcut or use it inside this app.'}
          <button className="pill" onClick={() => void client.access(true)}>
            {mac ? 'Check access' : 'Retry'}
          </button>
        </div>
      )}
    </>
  )
}

function Application() {
  const { preferences: p, platform } = useView()
  function retention(value: Preferences['retention']) {
    const apply = () => void client.update({ retention: value })
    const days = (v: Preferences['retention']) =>
      v === 'forever' ? Infinity : v === 'session' ? 0 : Number(v)
    if (days(value) < days(p.retention))
      client.confirm(
        'Shorten history?',
        value === 'session'
          ? 'Saved transcripts and recordings will be deleted. New transcripts will stay in memory until you quit.'
          : 'Transcripts and audio older than ' +
              value +
              ' day' +
              (value === '1' ? '' : 's') +
              ' will be removed now.',
        'Apply',
        apply,
      )
    else apply()
  }
  return (
    <>
      {platform !== 'linux' && (
        <section className="group">
          <Row label="Launch on login">
            <Switch
              label="Launch on login"
              checked={p.launchAtLogin}
              onChange={(launchAtLogin) => void client.update({ launchAtLogin })}
            />
          </Row>
          {platform === 'darwin' && (
            <Row label="Show in Dock">
              <Switch
                label="Show in Dock"
                checked={p.dock}
                onChange={(dock) => void client.update({ dock })}
              />
            </Row>
          )}
        </section>
      )}
      <h3>Recognition</h3>
      <div className="group">
        <Row
          label="Limit CPU use"
          description="Use a single recognition thread. Results may take longer."
        >
          <Switch
            label="Limit CPU use"
            checked={p.lowCPU}
            onChange={(lowCPU) => void client.update({ lowCPU })}
          />
        </Row>
      </div>
      <h3>Local history</h3>
      <div className="group">
        <Row label="Keep transcripts for">
          <Select
            aria-label="Keep transcripts for"
            value={p.retention}
            onChange={(e) => retention(e.target.value as Preferences['retention'])}
          >
            <option value="session">This session</option>
            <option value="1">1 day</option>
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="forever">Forever</option>
          </Select>
        </Row>
        <Row
          label="Save audio for playback"
          description={
            p.retention === 'session'
              ? 'Choose a longer history period to keep audio.'
              : 'Applies to new recordings and imported files.'
          }
        >
          <Switch
            label="Save audio for playback"
            disabled={p.retention === 'session'}
            checked={p.keepAudio}
            onChange={(keepAudio) => {
              if (!keepAudio) void client.update({ keepAudio })
              else
                client.confirm(
                  'Keep recordings on this device?',
                  'Save audio alongside each transcript until its history expires or you delete it.',
                  'Save audio',
                  () => void client.update({ keepAudio: true }),
                  false,
                )
            }}
          />
        </Row>
      </div>
      <div className="group">
        <Row label="Delete saved audio" description="Keep transcripts and notes.">
          <button
            className="pill"
            onClick={() =>
              client.confirm(
                'Delete saved audio?',
                'All recordings in this library will be removed. Transcripts will stay.',
                'Delete audio',
                () =>
                  void client.api
                    .deleteAudio()
                    .then(() => client.refresh())
                    .then(() => client.toast('Saved audio deleted'))
                    .catch((e) => client.error(e)),
              )
            }
          >
            Delete audio
          </button>
        </Row>
        <Row label="Clear history" description="Remove all dictations and meetings.">
          <button
            className="pill danger-text"
            onClick={() =>
              client.confirm(
                'Clear all history?',
                'Transcripts, meeting notes and saved audio will be permanently deleted.',
                'Clear history',
                () => void client.remove(client.state.entries.map((e) => e.id)),
              )
            }
          >
            Clear history
          </button>
        </Row>
      </div>
    </>
  )
}

function TextInput() {
  const { preferences: p, desktop, platform } = useView()
  return (
    <>
      <div className="group">
        <Row
          label="Paste result text"
          description="Check the original field and selection before inserting."
        >
          <Switch
            label="Paste result text"
            checked={p.autoPaste}
            onChange={(autoPaste) => void client.update({ autoPaste })}
          />
        </Row>
        <Row
          label="External editors"
          description={
            desktop.accessibility
              ? 'Available in supported fields.'
              : 'Review and copy when a field cannot be verified.'
          }
        >
          <button className="pill" onClick={() => void client.access(true)}>
            {desktop.accessibility ? (
              <>
                <CircleCheck size={14} />
                Enabled
              </>
            ) : platform === 'darwin' ? (
              'Allow access'
            ) : (
              'Check access'
            )}
          </button>
        </Row>
      </div>
      <p className="quiet explanatory">
        Dictation never presses Return. If you switch windows or move the selection, you can review the
        result before copying it. The original transcript remains in History.
      </p>
    </>
  )
}

function ModelDetails({ model: m }: { model: ModelStatus }) {
  const { preferences: p, downloads } = useView()
  const progress = downloads[m.id]
  return (
    <div className="model-details">
      <div className="model-hero">
        <span className="model-glyph">
          <AudioLines size={26} />
        </span>
        <h2>{m.name}</h2>
        <p>{m.description}</p>
      </div>
      <div className="group">
        <Row label="Transcribe with">
          <span className="line">
            <Laptop size={14} />
            This device
          </span>
        </Row>
        <Row label="Download size">{fileSize(m.size)}</Row>
        <Row label="Languages">{m.languages.length === 1 ? 'English' : m.languages.length}</Row>
        <Row label="Live results">{m.streaming ? 'Streaming' : 'Periodic previews'}</Row>
        <Row label="Translate to English">{m.translate ? 'Supported' : 'Unavailable'}</Row>
      </div>
      {progress ? (
        <div className="line">
          <progress max={progress.total} value={progress.received} />
          <span>{Math.floor((progress.received / progress.total) * 100)}%</span>
          <IconButton
            label="Cancel download"
            icon={CircleX}
            onClick={() => client.api.stopDownload(m.id)}
          />
        </div>
      ) : m.installed ? (
        <div className="line">
          <button
            className="pill danger-text"
            onClick={() =>
              client.confirm(
                'Remove ' + m.name + '?',
                'Modes using this voice model will need a download before they can record again.',
                'Remove',
                () => void client.removeModel(m.id),
              )
            }
          >
            <Trash2 size={13} />
            Remove
          </button>
          <div className="spacer" />
          <button
            className="pill primary"
            disabled={p.modelId === m.id && client.activeModel.id === m.id}
            onClick={() => client.useModel(m.id)}
          >
            {p.modelId === m.id && client.activeModel.id === m.id ? (
              <>
                <Check size={14} />
                Default model
              </>
            ) : (
              'Use as default'
            )}
          </button>
        </div>
      ) : (
        <button className="pill primary wide" onClick={() => void client.download(m.id, true)}>
          <Download size={15} />
          Download and use · {fileSize(m.size)}
        </button>
      )}
      {!m.installed && !progress && (
        <button
          className="text-button blue import-model"
          disabled={!!client.live}
          title={'Choose ' + releaseFor(m.id).filename}
          onClick={() => void client.download(m.id, true, true)}
        >
          Use an existing model file…
        </button>
      )}
      <p className="quiet explanatory">
        Downloads come from Hugging Face. Audio is transcribed locally. The model unloads after one idle
        minute.
      </p>
    </div>
  )
}

function Models() {
  const { models, preferences: p, downloads, selectedModel } = useView()
  const [query, setQuery] = useState('')
  const [favorite, setFavorite] = useState(false)
  const [installed, setInstalled] = useState(false)
  const selected = models.find((m) => m.id === selectedModel)
  if (selected)
    return (
      <>
        <div className="subhead">
          <IconButton
            label="Model library"
            icon={ChevronLeft}
            onClick={() => client.patch({ selectedModel: undefined })}
          />
          Model library
        </div>
        <ModelDetails model={selected} />
      </>
    )
  const visible = models.filter(
    (m) =>
      (!installed || m.installed) &&
      (!favorite || p.favorites.includes(m.id)) &&
      (m.name + ' ' + m.description).toLowerCase().includes(query.toLowerCase()),
  )
  return (
    <>
      <div className="subhead">
        <BookOpen size={16} />
        Model library
        <div className="spacer" />
        <IconButton
          label="Favorites"
          icon={Star}
          aria-pressed={favorite}
          onClick={() => setFavorite(!favorite)}
        />
        <IconButton
          label="Installed only"
          icon={ArrowDownToLine}
          aria-pressed={installed}
          onClick={() => setInstalled(!installed)}
        />
      </div>
      <SearchBox placeholder="Search models" value={query} onChange={setQuery} />
      <div className="model-table">
        <div className="table-head">
          <span>Model name</span>
          <span>Type</span>
          <span>Size</span>
        </div>
        {visible.map((m) => {
          const starred = p.favorites.includes(m.id)
          const progress = downloads[m.id]
          return (
            <div className="model-item" key={m.id}>
              <IconButton
                icon={Star}
                label={(starred ? 'Unfavorite ' : 'Favorite ') + m.name}
                className={starred ? 'starred' : ''}
                size={13}
                onClick={() =>
                  void client.update({
                    favorites: starred
                      ? p.favorites.filter((id) => id !== m.id)
                      : [...p.favorites, m.id],
                  })
                }
              />
              <button className="model-name" onClick={() => client.patch({ selectedModel: m.id })}>
                <span className={'model-badge ' + m.id}>
                  <AudioLines size={12} />
                </span>
                <span className="ellipsis">{m.name}</span>
                {m.id === p.modelId && (
                  <i title="Default model" className={'dot ' + (m.installed ? 'ready' : '')} />
                )}
                <span className="spacer" />
                <span className="model-type">{m.streaming ? 'Live' : 'Batch'}</span>
                <span className="model-size">
                  {progress
                    ? Math.floor((progress.received / progress.total) * 100) + '%'
                    : fileSize(m.size)}
                </span>
              </button>
              {progress ? (
                <IconButton
                  label={'Cancel download ' + m.name}
                  icon={CircleX}
                  onClick={() => client.api.stopDownload(m.id)}
                />
              ) : m.installed ? (
                <IconButton
                  icon={m.id === p.modelId ? CircleCheck : ChevronRight}
                  label={'Manage ' + m.name}
                  onClick={() => client.patch({ selectedModel: m.id })}
                />
              ) : (
                <IconButton
                  label={'Download ' + m.name}
                  icon={Download}
                  size={14}
                  onClick={() => void client.download(m.id)}
                />
              )}
            </div>
          )
        })}
      </div>
      {!visible.length && <p className="quiet">No matching voice models.</p>}
      <p className="quiet explanatory">
        All voice models run on this device. Choose a model to see supported features or set it as the
        default.
      </p>
    </>
  )
}

const tabs = [
  ['Appearance', Moon, Appearance],
  ['Sound', Volume2, Sound],
  ['Shortcuts', Keyboard, Shortcuts],
  ['Application', Monitor, Application],
  ['Models', Cpu, Models],
  ['Text input', Type, TextInput],
] as const

export function Settings() {
  const { settings, version, toast } = useView()
  const [advanced, setAdvanced] = useState(settings === 'Text input')
  const Panel = tabs.find(([label]) => label === settings)![2]
  const select = (tab: SettingsTab) => client.settings(tab)
  return (
    <Sheet title="Settings" className="settings" hideTitle>
      <nav>
        <h2>Settings</h2>
        <button className="nav-row" onClick={() => client.screen('dictate')}>
          <span className="badge">
            <AudioLines size={12} />
          </span>
          Dictation modes
        </button>
        <button className="nav-row" onClick={() => client.screen('vocabulary')}>
          <span className="badge">
            <BookOpen size={12} />
          </span>
          Vocabulary
        </button>
        {tabs.map(([label, Icon], i) => (
          <div key={label}>
            {i === 5 && (
              <button
                className="disclosure"
                aria-expanded={advanced}
                onClick={() => setAdvanced(!advanced)}
              >
                Advanced {advanced ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              </button>
            )}
            {(i < 5 || advanced) && (
              <button
                className={'nav-row ' + (i === 3 ? 'separated' : '')}
                aria-current={label === settings ? 'page' : undefined}
                onClick={() => select(label)}
              >
                <span className="badge">
                  <Icon size={12} />
                </span>
                {label}
              </button>
            )}
          </div>
        ))}
        <div className="spacer" />
        <button className="nav-row" onClick={() => client.open('help')}>
          <Headphones size={14} />
          Help
        </button>
        <div className="version line">
          <Settings2 size={13} />
          Version {version}
        </div>
      </nav>
      <IconButton
        icon={X}
        label="Close settings"
        className="close-settings"
        onClick={() => client.dismiss()}
      />
      <section className="settings-content scroll" key={settings}>
        <Panel />
      </section>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </Sheet>
  )
}
