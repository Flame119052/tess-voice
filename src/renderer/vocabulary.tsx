import { useMemo, useRef, useState } from 'react'
import { ArrowRight, BookOpen, Check, Download, FileUp, PencilLine, Plus, Search, X } from 'lucide-react'
import { dictionary, readWords, rowsFor, writeWords, type Word } from '../shared/vocabulary.js'
import { client, useView } from './client.js'
import { IconButton, Keys, PaneTitle, SearchBox } from './components.js'
import { saveFile } from './utils.js'

export function Vocabulary() {
  const { preferences: p, platform, searching } = useView()
  const file = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const replaceField = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [spoken, setSpoken] = useState('')
  const [replacement, setReplacement] = useState('')
  const [replacing, setReplacing] = useState(false)
  const [editing, setEditing] = useState<Word>()
  const rows = useMemo(
    () => rowsFor(p.vocabulary).sort((a, b) => a.spoken.localeCompare(b.spoken)),
    [p.vocabulary],
  )
  const filtered = rows.filter(
    (w) => !searching || (w.spoken + ' ' + w.replacement).toLowerCase().includes(query.toLowerCase()),
  )
  function save(list: Word[]) {
    try {
      void client.update({ vocabulary: dictionary(list) })
      return true
    } catch (error) {
      client.error(error)
      return false
    }
  }
  function reset() {
    setEditing(undefined)
    setSpoken('')
    setReplacement('')
    setReplacing(false)
  }
  function replace() {
    setReplacing(true)
    requestAnimationFrame(() => replaceField.current?.focus())
  }
  function add() {
    if (!spoken.trim()) {
      field.current?.focus()
      return
    }
    if (replacing && !replacement.trim()) {
      replace()
      return
    }
    const other = rows.filter((w) => w !== editing)
    if (other.some((w) => w.spoken.toLowerCase() === spoken.trim().toLowerCase())) {
      client.toast('This word already exists. Click it to edit.')
      return
    }
    if (save([...other, { spoken, replacement: replacing ? replacement : '' }])) {
      reset()
      field.current?.focus()
    }
  }
  function edit(word: Word) {
    setEditing(word)
    setSpoken(word.spoken)
    setReplacement(word.replacement)
    setReplacing(!!word.replacement)
    field.current?.focus()
  }
  async function importCSV(input: File) {
    try {
      if (input.size > 1_500_000) throw new Error('Choose a CSV or text file under 1.5 MB.')
      const added = readWords(await input.text())
      const next = dictionary([...rows, ...added])
      const count = rowsFor(next).length - rows.length
      if (count === 0) {
        client.toast('These words are already in your vocabulary.')
        return
      }
      client.confirm(
        'Import vocabulary?',
        count + ' new entries will be added. Existing matches keep their current spelling.',
        'Import',
        () => {
          reset()
          void client.update({ vocabulary: next })
        },
        false,
      )
    } catch (error) {
      client.error(error)
    }
  }
  return (
    <>
      <PaneTitle
        info="Add names or technical words, or replace a spoken phrase with the exact spelling you want."
        actions={
          <>
            {rows.length > 0 && (
              <>
                <IconButton
                  icon={Search}
                  label="Search vocabulary"
                  onClick={() => client.patch({ searching: !searching })}
                />
                <IconButton
                  icon={Download}
                  label="Export vocabulary"
                  onClick={() => saveFile(writeWords(rows), 'text/csv', 'Vocabulary.csv')}
                />
              </>
            )}
            <IconButton icon={FileUp} label="Import vocabulary" onClick={() => file.current?.click()} />
            <input
              type="file"
              hidden
              ref={file}
              aria-label="Vocabulary file"
              accept=".csv,.txt,.tsv"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void importCSV(f)
                e.target.value = ''
              }}
            />
          </>
        }
      >
        Vocabulary
      </PaneTitle>
      <div className="scroll vocabulary">
        <form
          className="word-form"
          onSubmit={(e) => {
            e.preventDefault()
            add()
          }}
        >
          <input
            ref={field}
            autoFocus
            placeholder="New word or replacement"
            aria-label="New word or replacement"
            value={spoken}
            maxLength={120}
            onChange={(e) => setSpoken(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                replace()
              } else if (e.key === 'Escape') reset()
            }}
          />
          {replacing && (
            <>
              <ArrowRight size={14} />
              <input
                ref={replaceField}
                placeholder="Replace with…"
                aria-label="Replace with"
                maxLength={120}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
              />
            </>
          )}
          <button type="submit" className="text-button" disabled={!spoken.trim()}>
            {editing ? (
              <>
                <Check size={12} />
                Save
              </>
            ) : replacing ? (
              <>
                <Plus size={12} />
                Add
              </>
            ) : (
              'Add word'
            )}{' '}
            <kbd>↵</kbd>
          </button>
          {!replacing && (
            <button type="button" className="text-button" onClick={replace}>
              Replace with…{' '}
              <Keys
                shortcut={platform === 'darwin' ? 'Command+Enter' : 'Control+Enter'}
                mac={platform === 'darwin'}
              />
            </button>
          )}
          {(replacing || editing) && <IconButton icon={X} label="Cancel edit" onClick={reset} />}
        </form>
        {searching && (
          <SearchBox
            value={query}
            onChange={setQuery}
            placeholder="Search vocabulary"
            onClose={() => client.patch({ searching: false })}
          />
        )}
        <div className="word-list">
          {filtered.map((w) => (
            <div key={w.spoken} className="word">
              <button onClick={() => edit(w)}>
                <span>{w.spoken}</span>
                {w.replacement && (
                  <>
                    <ArrowRight size={14} />
                    <span>{w.replacement}</span>
                  </>
                )}
              </button>
              <IconButton icon={PencilLine} label={'Edit ' + w.spoken} onClick={() => edit(w)} />
              <IconButton
                icon={X}
                label={'Remove ' + w.spoken}
                onClick={() => {
                  if (editing === w) reset()
                  save(rows.filter((row) => row !== w))
                  client.toast('Word removed')
                }}
              />
            </div>
          ))}
        </div>
        {!rows.length ? (
          <div className="empty small">
            <span className="empty-glyph">
              <BookOpen size={25} />
            </span>
            <h2>Personal vocabulary</h2>
            <p>
              Add names, abbreviations and words you often dictate. Use a replacement for exact
              spellings.
            </p>
            <button
              className="example"
              onClick={() => {
                setSpoken('speech service dot ts')
                setReplacement('SpeechService.ts')
                replace()
              }}
            >
              speech service dot ts <ArrowRight size={12} /> SpeechService.ts
            </button>
          </div>
        ) : (
          !filtered.length && <p className="quiet">No matching words.</p>
        )}
      </div>
    </>
  )
}
