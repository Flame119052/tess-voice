import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  CopyPlus,
  Ellipsis,
  GripVertical,
  Mic,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { activeMode, newMode, styles, type Mode } from '../shared/preferences.js'
import { S1_ID, S1_NAME } from '../shared/normalizer.js'
import { client, useView } from './client.js'
import { IconButton, ModeIcon, PaneTitle, Row, SearchBox, Select, Sheet, Switch } from './components.js'

const labels: Record<Mode['style'], string> = {
  dictation: 'Dictation',
  verbatim: 'Voice to text',
  email: 'Mail',
  message: 'Message',
  note: 'Note',
  list: 'List',
}
const displayLanguages = new Intl.DisplayNames(['en'], { type: 'language' })
function languageLabel(code: string) {
  try {
    return displayLanguages.of(code) ?? code
  } catch {
    return code
  }
}
function reorder(from: string, to: string) {
  const p = client.state.preferences
  const list = p.modes.slice()
  const src = list.findIndex((m) => m.id === from)
  const dest = list.findIndex((m) => m.id === to)
  if (src < 0 || dest < 0 || src === dest) return
  list.splice(dest, 0, ...list.splice(src, 1))
  void client.update({ modes: list })
}

export function ModePicker() {
  const { preferences: p } = useView()
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [dragging, setDragging] = useState('')
  const list = p.modes.filter((m) => m.name.toLowerCase().includes(query.toLowerCase()))
  function pick(id: string) {
    client.setMode(id)
    client.dismiss()
  }
  return (
    <Sheet title="Change mode" className="mode-picker">
      <div
        onKeyDown={(event) => {
          if (!list.length) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const index = (cursor + list.length + (event.key === 'ArrowDown' ? 1 : -1)) % list.length
            setCursor(index)
            document.querySelectorAll('.picker-row')[index]?.scrollIntoView({ block: 'nearest' })
          } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
            event.preventDefault()
            pick(list[cursor].id)
          } else if (!query && /^[1-9]$/.test(event.key) && list[Number(event.key) - 1]) {
            event.preventDefault()
            pick(list[Number(event.key) - 1].id)
          }
        }}
      >
        <SearchBox
          value={query}
          onChange={(v) => {
            setQuery(v)
            setCursor(0)
          }}
          placeholder="Search modes"
        />
        <div className="picker-list scroll">
          {list.map((mode, i) => (
            <div
              key={mode.id}
              draggable={!query}
              onDragStart={() => setDragging(mode.id)}
              onDragEnd={() => setDragging('')}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                e.stopPropagation()
                reorder(dragging, mode.id)
              }}
              className={'picker-row ' + (i === cursor ? 'highlight' : '')}
            >
              <GripVertical size={13} className="dim" />
              <button onClick={() => pick(mode.id)} onMouseMove={() => setCursor(i)}>
                <ModeIcon mode={mode} />
                <span className="ellipsis">{mode.name}</span>
                <div className="spacer" />
                {p.modeId === mode.id ? <Check size={15} /> : i < 9 && <kbd>{i + 1}</kbd>}
              </button>
              {!query && (
                <div className="move">
                  <IconButton
                    label="Move up"
                    icon={ArrowUp}
                    disabled={!i}
                    onClick={() => reorder(mode.id, list[i - 1].id)}
                  />
                  <IconButton
                    label="Move down"
                    icon={ArrowDown}
                    disabled={i === list.length - 1}
                    onClick={() => reorder(mode.id, list[i + 1].id)}
                  />
                </div>
              )}
            </div>
          ))}
          {!list.length && <p className="quiet">No matching modes</p>}
        </div>
      </div>
      <footer>
        <button className="pill" onClick={() => client.screen('dictate')}>
          Edit modes
        </button>
        <div className="spacer" />
        <span className="quiet">
          <kbd>↑</kbd> <kbd>↓</kbd> Select &nbsp; <kbd>↵</kbd> Apply
        </span>
      </footer>
    </Sheet>
  )
}

function ActivateApps({ mode, change }: { mode: Mode; change: (patch: Partial<Mode>) => void }) {
  const [name, setName] = useState('')
  const p = client.state.preferences
  function add() {
    const app = name.trim()
    if (!app) return
    const exists = p.modes.find((m) => m.apps.some((n) => n.toLowerCase() === app.toLowerCase()))
    if (exists) {
      client.toast('Already assigned to ' + exists.name)
      return
    }
    change({ apps: [...mode.apps, app] })
    setName('')
  }
  return (
    <div className="app-assign">
      <div className="chips">
        {mode.apps.map((app) => (
          <button
            key={app}
            title={'Remove ' + app}
            onClick={() => change({ apps: mode.apps.filter((a) => a !== app) })}
          >
            {app}
            <X size={12} />
          </button>
        ))}
      </div>
      <form
        className="line"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <input
          placeholder="Application name"
          aria-label="Application name"
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="pill" type="submit" disabled={!name.trim()}>
          Add
        </button>
      </form>
      <p className="quiet">
        Match the app name shown under a dictation. The first matching mode applies when you use the
        global shortcut.
      </p>
    </div>
  )
}

function LanguageModel({ mode, change }: { mode: Mode; change: (patch: Partial<Mode>) => void }) {
  const { s1Installed, downloads } = useView()
  const progress = downloads[S1_ID]
  const selected = mode.languageModel === S1_ID
  const [models, setModels] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  function load() {
    setLoading(true)
    void client.api
      .listLanguageModels()
      .then((list) => {
        setModels(list)
        setError(list.length ? '' : 'No local models found. Install a model in Ollama to continue.')
      })
      .catch(() => setError('Start Ollama on this device to use a local language model.'))
      .finally(() => setLoading(false))
  }
  function select(languageModel: string) {
    if (languageModel === S1_ID) {
      if (s1Installed) {
        change({ languageModel, cleanup: true })
        return
      }
      client.confirm(
        'Download ' + S1_NAME + '?',
        'Download 484 MB from Hugging Face. English dictations are formatted on this device. The original transcript stays available in History.',
        'Download and use',
        async () => {
          if (await client.download(S1_ID)) change({ languageModel, cleanup: true })
        },
        false,
      )
      return
    }
    if (!languageModel) {
      change({ languageModel: '' })
      return
    }
    client.confirm(
      'Use ' + languageModel + ' for this mode?',
      'Send finished transcripts in this mode to Ollama at 127.0.0.1:11434 for formatting. Only the transcript and instructions are shared. Your microphone audio stays in the recognizer.',
      'Allow Ollama',
      () => change({ languageModel, cleanup: true }),
      false,
    )
  }
  return (
    <>
      <Row
        label="Language model"
        description={
          selected
            ? 'On device · English cleanup'
            : mode.languageModel
              ? 'Ollama · 127.0.0.1:11434'
              : undefined
        }
      >
        <div className="line">
          <Select
            aria-label="Language model"
            value={mode.languageModel}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">Built-in formatting</option>
            <option value={S1_ID} disabled={!!progress}>
              {S1_NAME}
              {s1Installed ? '' : ' · Download'}
            </option>
            {[...new Set([mode.languageModel, ...models])]
              .filter((name) => name && name !== S1_ID)
              .map((name) => (
                <option key={name}>{name}</option>
              ))}
          </Select>
          <IconButton icon={Search} label="Find Ollama models" onClick={load} disabled={loading} />
        </div>
      </Row>
      {progress ? (
        <Row label={S1_NAME}>
          <div className="line">
            <progress
              aria-label="Installing language model"
              value={progress.received}
              max={progress.total}
            />
            <button className="pill" onClick={() => client.api.stopDownload(S1_ID)}>
              Cancel
            </button>
          </div>
        </Row>
      ) : selected ? (
        <div className="line row-note">
          <span>
            {s1Installed ? 'Uses the preset for tone and layout.' : 'The language model is missing.'}
          </span>
          <div className="spacer" />
          {s1Installed ? (
            <button
              className="text-button"
              onClick={() =>
                client.confirm(
                  'Remove ' + S1_NAME + '?',
                  'Modes that use this model will switch to built-in formatting. Your transcripts stay in History.',
                  'Remove',
                  () => void client.removeModel(S1_ID),
                )
              }
            >
              Remove model
            </button>
          ) : (
            <button className="pill" onClick={() => select(S1_ID)}>
              Download
            </button>
          )}
        </div>
      ) : null}
      {(error || loading) && <p className="row-note">{loading ? 'Checking Ollama…' : error}</p>}
      {mode.languageModel && !selected && (
        <div className="instructions">
          <label htmlFor="instructions">Custom instructions</label>
          <textarea
            id="instructions"
            value={mode.prompt}
            maxLength={4000}
            rows={4}
            placeholder="Keep my phrasing and use concise paragraphs."
            onChange={(e) => change({ prompt: e.target.value })}
          />
        </div>
      )}
    </>
  )
}

function Editor({ mode }: { mode: Mode }) {
  const { preferences: p, models } = useView()
  const [name, setName] = useState(mode.name)
  const [assign, setAssign] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const model = models.find((m) => m.id === (mode.modelId || p.modelId)) || models[0]
  const change = (patch: Partial<Mode>) =>
    void client.update({
      modes: client.state.preferences.modes.map((m) => (m.id === mode.id ? { ...m, ...patch } : m)),
    })
  function rename() {
    if (
      !name.trim() ||
      client.state.preferences.modes.some(
        (m) => m.id !== mode.id && m.name.toLowerCase() === name.trim().toLowerCase(),
      )
    ) {
      setName(mode.name)
      client.toast('Enter a unique mode name.')
    } else if (name.trim() !== mode.name) change({ name: name.trim() })
  }
  function remove() {
    client.confirm(
      'Delete ' + mode.name + '?',
      'Your saved dictations will stay in History.',
      'Delete',
      () => {
        const modes = p.modes.filter((m) => m.id !== mode.id)
        void client.update({ modes, modeId: modes[0].id })
      },
    )
  }
  return (
    <div className="mode-editor">
      <div className="mode-heading">
        <span className="mode-emblem">
          <ModeIcon mode={mode} size={16} />
        </span>
        <input
          className="name-input"
          aria-label="Mode name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
          maxLength={48}
        />
        <button className="pill" disabled={!!client.live} onClick={() => void client.capture.start()}>
          <Mic size={13} />
          Record
        </button>
      </div>
      <section className="group">
        <Row label="Preset" hint="Choose how this mode lays out your transcript.">
          <Select
            aria-label="Preset"
            value={mode.style}
            onChange={(e) => {
              const style = e.target.value as Mode['style']
              change({
                style,
                cleanup: style !== 'verbatim',
                ...(style === 'verbatim' ? { languageModel: '' } : {}),
              })
            }}
          >
            {styles.map((style) => (
              <option key={style} value={style}>
                {labels[style]}
              </option>
            ))}
          </Select>
        </Row>
        {mode.style !== 'verbatim' ? (
          <Row
            label="Clean up transcript"
            description="Format punctuation, numbers and spoken corrections."
          >
            <Switch
              label="Clean up transcript"
              checked={mode.cleanup}
              onChange={(cleanup) => change({ cleanup })}
            />
          </Row>
        ) : (
          <p className="row-note">Keep the recognizer’s original wording, punctuation and spacing.</p>
        )}
      </section>
      <section className="group">
        <Row label="Language">
          <Select
            aria-label="Language"
            value={mode.language}
            onChange={(e) => change({ language: e.target.value })}
          >
            <option value="auto">
              {model.languages.length === 1
                ? 'Default · ' + languageLabel(model.languages[0])
                : 'Auto detect'}
            </option>
            {model.languages
              .map((code) => [code, languageLabel(code)])
              .sort((a, b) => a[1].localeCompare(b[1]))
              .map(([code, text]) => (
                <option value={code} key={code}>
                  {text}
                </option>
              ))}
          </Select>
        </Row>
        <Row
          label="Voice model"
          hint="Every voice model runs on this device."
          description={!model.installed ? 'Download required' : undefined}
        >
          <div className="line">
            <Select
              aria-label="Voice model"
              value={mode.modelId}
              onChange={(e) => {
                const modelId = e.target.value
                const next = models.find((m) => m.id === (modelId || p.modelId))!
                change({
                  modelId,
                  language: next.languages.includes(mode.language) ? mode.language : 'auto',
                  translate: mode.translate && next.translate,
                })
              }}
            >
              <option value="">Default · {models.find((m) => m.id === p.modelId)?.name}</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {!m.installed ? ' ↓' : ''}
                </option>
              ))}
            </Select>
            <IconButton
              icon={Ellipsis}
              label="Manage voice models"
              onClick={() => client.settings('Models', model.id)}
            />
          </div>
        </Row>
        {model.translate && (
          <Row label="Translate to English">
            <Switch
              label="Translate to English"
              checked={mode.translate}
              onChange={(translate) => change({ translate })}
            />
          </Row>
        )}
        {mode.cleanup && mode.style !== 'verbatim' && <LanguageModel mode={mode} change={change} />}
      </section>
      <section className="group">
        <Row label="Activate for apps">
          <button className="pill" onClick={() => setAssign(!assign)}>
            {mode.apps.length ? mode.apps.length + ' assigned' : 'Add apps'}
            <ChevronDown size={12} />
          </button>
        </Row>
        {assign && <ActivateApps mode={mode} change={change} />}
        <Row
          label="Auto paste"
          description={
            p.autoPaste
              ? 'Insert at the verified original selection.'
              : 'Disabled in Text input settings.'
          }
        >
          <Switch
            label="Auto paste for this mode"
            checked={mode.autoPaste && p.autoPaste}
            disabled={!p.autoPaste}
            onChange={(autoPaste) => change({ autoPaste })}
          />
        </Row>
      </section>
      <button className="disclosure" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
        {advanced ? <ChevronDown size={13} /> : <ChevronRight size={13} />}Advanced settings
      </button>
      {advanced && (
        <section className="group">
          <Row label="Duplicate mode">
            <IconButton
              icon={CopyPlus}
              label="Duplicate mode"
              disabled={p.modes.length >= 100}
              onClick={() => {
                const next = {
                  ...mode,
                  id: crypto.randomUUID(),
                  apps: [],
                  name: uniqueName(mode.name + ' copy'),
                }
                void client.update({ modes: [...p.modes, next], modeId: next.id })
              }}
            />
          </Row>
          <Row label="Delete this mode">
            <IconButton
              icon={Trash2}
              label="Delete mode"
              className="danger-text"
              disabled={p.modes.length === 1}
              onClick={remove}
            />
          </Row>
        </section>
      )}
    </div>
  )
}

function uniqueName(base: string) {
  let name = base
  let i = 2
  while (client.state.preferences.modes.some((m) => m.name === name)) name = base + ' ' + i++
  return name
}

export function Modes() {
  const { preferences: p } = useView()
  const active = activeMode(p)
  const selected = useRef<HTMLButtonElement>(null)
  const [dragging, setDragging] = useState('')
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active.id])
  return (
    <>
      <PaneTitle
        info="Choose a mode, then tune how it turns your voice into text."
        actions={
          <>
            <IconButton label="Change mode" icon={Search} onClick={() => client.open('modes')} />
            <IconButton
              label="Create mode"
              icon={Plus}
              disabled={p.modes.length >= 100}
              onClick={() => setCreating(true)}
            />
          </>
        }
      >
        Dictation modes
      </PaneTitle>
      <div className="mode-tabs" role="tablist" aria-label="Dictation modes">
        {p.modes.map((m) => (
          <button
            role="tab"
            aria-selected={active.id === m.id}
            ref={active.id === m.id ? selected : null}
            key={m.id}
            draggable
            onDragStart={() => setDragging(m.id)}
            onDragEnd={() => setDragging('')}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.stopPropagation()
              reorder(dragging, m.id)
            }}
            onClick={() => client.setMode(m.id)}
            onContextMenu={(e) => {
              e.preventDefault()
              client.setMode(m.id)
              client.toast(m.name + ' is active')
            }}
          >
            <ModeIcon mode={m} size={13} />
            <span className="ellipsis">{m.name}</span>
            {m.id === active.id && <i className="dot ready" />}
          </button>
        ))}
        <IconButton icon={ChevronDown} label="All modes" onClick={() => client.open('modes')} />
      </div>
      <div className="scroll mode-scroll" role="tabpanel">
        <Editor mode={active} key={active.id} />
      </div>
      {creating && (
        <Sheet title="New mode" dismiss={() => setCreating(false)}>
          <p className="quiet">Choose a preset. You can rename it and adjust its settings.</p>
          <div className="preset-list">
            {styles.map((style) => {
              const mode = newMode(crypto.randomUUID(), uniqueName(labels[style]), style)
              return (
                <button
                  key={style}
                  className="group line"
                  onClick={() => {
                    void client.update({ modes: [...p.modes, mode], modeId: mode.id })
                    setCreating(false)
                  }}
                >
                  <ModeIcon mode={mode} size={17} />
                  {labels[style]}
                  <div className="spacer" />
                  <ChevronRight size={14} />
                </button>
              )
            })}
            <button
              className="group line"
              onClick={() => {
                const mode = newMode(crypto.randomUUID(), uniqueName('Custom'), 'dictation')
                void client.update({ modes: [...p.modes, mode], modeId: mode.id })
                setCreating(false)
              }}
            >
              <Sparkles size={17} />
              Custom
              <div className="spacer" />
              <ChevronRight size={14} />
            </button>
          </div>
        </Sheet>
      )}
    </>
  )
}
