import { useMemo, useState } from 'react'
import {
  CalendarDays,
  ChevronLeft,
  Copy,
  Download,
  FileAudio,
  Info,
  Mic,
  Plus,
  Search,
  Trash2,
} from 'lucide-react'
import type { Entry } from '../shared/api.js'
import { client, useView } from './client.js'
import { IconButton, PaneTitle, SearchBox, Segmented, Sheet } from './components.js'
import { AudioPlayer, Inspector } from './history.js'
import { Activity } from './recorder.js'
import { duration, groupByDay, saveFile } from './utils.js'
import { Microphones } from './settings.js'

function MeetingNotepad({ readOnly = false }: { readOnly?: boolean }) {
  const [notes, setNotes] = useState(client.meetingNotes)
  return (
    <section className="notepad">
      <div className="line">
        <h3>Meeting notes</h3>
        <div className="spacer" />
        <small>{readOnly ? 'Saving with transcript…' : 'Private · Saved with transcript'}</small>
      </div>
      <textarea
        aria-label="Private meeting notes"
        value={notes}
        readOnly={readOnly}
        maxLength={500_000}
        placeholder="Write notes while you record…"
        onChange={(event) => {
          client.meetingNotes = event.target.value
          setNotes(client.meetingNotes)
        }}
      />
    </section>
  )
}

export function NewMeeting() {
  const [title, setTitle] = useState('')
  const { preferences: p } = useView()
  const model = client.activeModel
  return (
    <Sheet title="New meeting">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          client.screen('meetings')
          void client.capture.start({
            kind: 'meeting',
            title:
              title.trim() ||
              'Meeting · ' +
                new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
          })
        }}
      >
        <input
          className="full-input"
          data-autofocus
          aria-label="Meeting title"
          placeholder="Meeting title"
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <div className="line">
          <Mic size={15} />
          Microphone
          <div className="spacer" />
          <Microphones />
        </div>
        {client.meetingNotes && (
          <>
            <p className="explanatory">
              These unsaved notes will carry over to the new recording. You can edit or clear them here.
            </p>
            <MeetingNotepad />
          </>
        )}
        <p className="quiet explanatory">
          Only the selected microphone is captured. Let everyone know before you record. {model.name}{' '}
          transcribes on this device.{' '}
          {p.keepAudio ? 'Audio will be saved locally.' : 'Audio is discarded after transcription.'}
        </p>
        <footer>
          <button
            type="button"
            className="pill"
            onClick={() => {
              client.dismiss()
              client.chooseFile(true)
            }}
          >
            <FileAudio size={14} />
            Import recording
          </button>
          <div className="spacer" />
          <button className="pill primary" disabled={!!client.live}>
            <Mic size={14} />
            Start meeting
          </button>
        </footer>
      </form>
    </Sheet>
  )
}

function MeetingDetail({ entry }: { entry: Entry }) {
  const [title, setTitle] = useState(entry.title)
  const [text, setText] = useState(entry.text)
  const [notes, setNotes] = useState(entry.notes)
  const [inspect, setInspect] = useState(false)
  const [original, showOriginal] = useState(false)
  const changed = notes !== entry.notes || text !== entry.text || title !== entry.title
  async function save() {
    if (!changed) return true
    if (!text.trim()) {
      client.toast('Keep at least one word in the transcript.')
      return false
    }
    const name = title.trim() || entry.title
    setTitle(name)
    return await client.edit(entry.id, { text, notes, title: name })
  }
  const sentences = useMemo(
    () =>
      Array.from(new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(entry.raw), (part) =>
        part.segment.trim(),
      ),
    [entry.raw],
  )
  const actionItems = sentences.filter((s) =>
    /\b(?:need to|action item|follow up|we should|will|i['’]ll|please|due by|by (?:tomorrow|monday|tuesday|wednesday|thursday|friday))\b/i.test(
      s,
    ),
  )
  return (
    <>
      <PaneTitle
        actions={
          <>
            <IconButton icon={Info} label="Recording info" onClick={() => setInspect(true)} />
            <IconButton
              icon={Copy}
              label="Copy transcript"
              onClick={() => void client.copy(original ? entry.raw : text)}
            />
            <IconButton
              icon={Download}
              label="Export meeting"
              onClick={() =>
                saveFile([title, notes, text].filter(Boolean).join('\n\n'), 'text/plain', title + '.txt')
              }
            />
            <IconButton
              icon={Trash2}
              label="Delete meeting"
              onClick={() =>
                client.confirm(
                  'Delete meeting?',
                  'The transcript, notes and any saved recording will be removed.',
                  'Delete',
                  () => void client.remove([entry.id]),
                )
              }
            />
          </>
        }
      >
        <IconButton
          icon={ChevronLeft}
          label="Back to meetings"
          onClick={async () => {
            if (await save()) client.patch({ selected: undefined })
          }}
        />
        Meeting
      </PaneTitle>
      <div className="meeting-detail">
        <input
          aria-label="Meeting title"
          className="name-input"
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => void save()}
        />
        <div className="line quiet">
          {new Date(entry.created).toLocaleString()} · {duration(entry.duration)} · {entry.model}
          <div className="spacer" />
          <button className="pill" disabled={!changed} onClick={() => void save()}>
            {changed ? 'Save changes' : 'Saved'}
          </button>
        </div>
        <div className="meeting-panes">
          <section className="scroll">
            <h2>Notes</h2>
            <textarea
              aria-label="Meeting notes"
              placeholder="Write private notes…"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              onBlur={() => void save()}
            />
            {!!actionItems.length && (
              <>
                <h3>Possible follow-ups</h3>
                {actionItems.slice(0, 12).map((text, index) => (
                  <button
                    key={index}
                    className="excerpt"
                    title="Add to notes"
                    onClick={() => {
                      const next = notes + (notes ? '\n' : '') + '• ' + text
                      setNotes(next)
                      void client.edit(entry.id, { notes: next })
                    }}
                  >
                    {text}
                    <Plus size={12} />
                  </button>
                ))}
              </>
            )}
          </section>
          <section className="scroll">
            <div className="line">
              <h2>Transcript</h2>
              <div className="spacer" />
              <Segmented
                label="Meeting transcript version"
                value={original ? 'raw' : 'text'}
                options={[
                  { id: 'text', label: 'Edited' },
                  { id: 'raw', label: 'Original' },
                ]}
                onChange={(value) => showOriginal(value === 'raw')}
              />
            </div>
            <textarea
              aria-label="Meeting transcript"
              readOnly={original}
              value={original ? entry.raw : text}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => void save()}
            />
          </section>
        </div>
        {entry.audio && <AudioPlayer entry={entry} />}
      </div>
      {inspect && <Inspector entry={entry} close={() => setInspect(false)} />}
    </>
  )
}

export function Meetings() {
  const { entries, selected, searching } = useView()
  const [query, setQuery] = useState('')
  const meetings = entries.filter((item) => item.kind === 'meeting')
  const visible = meetings.filter(
    (e) =>
      !searching ||
      [e.title, e.text, e.notes].some((v) => v.toLowerCase().includes(query.toLowerCase())),
  )
  const entry = meetings.find((m) => m.id === selected)
  if (entry && !client.live) return <MeetingDetail entry={entry} key={entry.id} />
  return (
    <>
      <PaneTitle
        info="Transcribe a microphone or import an existing recording. Keep meeting notes alongside your transcript."
        actions={
          <>
            <IconButton
              icon={Plus}
              label="New meeting"
              disabled={!!client.live}
              onClick={() => client.open('meeting')}
            />
            <IconButton
              icon={Search}
              label="Search meetings"
              onClick={() => client.patch({ searching: !searching })}
            />
            <IconButton
              icon={FileAudio}
              label="Import meeting"
              disabled={!!client.live}
              onClick={() => client.chooseFile(true)}
            />
          </>
        }
      >
        Meeting recorder
      </PaneTitle>
      <div className="scroll meetings">
        {searching && (
          <SearchBox
            placeholder="Search meetings"
            value={query}
            onChange={setQuery}
            onClose={() => client.patch({ searching: false })}
          />
        )}
        {client.live && <Activity />}
        {client.live?.kind === 'meeting' && !client.live.imported && (
          <MeetingNotepad readOnly={!['preparing', 'recording'].includes(client.live.phase)} />
        )}
        {groupByDay(visible).map(([label, rows]) => (
          <section className="timeline" key={label}>
            <h3>{label}</h3>
            {rows.map((meeting) => (
              <div key={meeting.id}>
                <div className="time">
                  <time>
                    {new Date(meeting.created).toLocaleTimeString(undefined, {
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </time>
                  <small>{duration(meeting.duration)}</small>
                </div>
                <i className="dot" />
                <button
                  className="group meeting-card"
                  onClick={() => client.patch({ selected: meeting.id })}
                >
                  <strong className="ellipsis">{meeting.title || 'Untitled meeting'}</strong>
                  <span className="ellipsis quiet">{meeting.notes || meeting.text}</span>
                </button>
              </div>
            ))}
          </section>
        ))}
        {!meetings.length && !client.live ? (
          <div className="empty">
            <span className="empty-glyph">
              <CalendarDays size={28} />
            </span>
            <h2>Record your first meeting</h2>
            <p>Keep a searchable transcript and your notes together on this device.</p>
            <div className="line">
              <button className="pill primary prominent" onClick={() => client.open('meeting')}>
                <Plus size={14} />
                New meeting
              </button>
              <button className="pill prominent" onClick={() => client.chooseFile(true)}>
                Import recording
              </button>
            </div>
          </div>
        ) : (
          !visible.length && searching && <p className="quiet">No matching meetings.</p>
        )}
      </div>
    </>
  )
}
