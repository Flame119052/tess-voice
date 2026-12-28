import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AudioLines,
  CirclePause,
  EyeOff,
  LoaderCircle,
  Maximize2,
  MessageCircle,
  Minimize2,
  Play,
  Square,
  X,
} from 'lucide-react'
import type { Action, Live } from '../shared/api.js'
import { formatterName } from '../shared/normalizer.js'
import { IconButton, Keys } from './components.js'
import { client, useLive } from './client.js'
import { duration } from './utils.js'

export function Meter({ input, step, count = 72 }: { input: number; step: number; count?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const levels = useRef<number[]>([])
  useLayoutEffect(() => {
    const node = canvas.current!
    const ctx = node.getContext('2d')
    if (!ctx) return
    levels.current.push(input)
    if (levels.current.length > count) levels.current = levels.current.slice(-count)
    const w = node.width / count
    const h = node.height
    ctx.clearRect(0, 0, node.width, h)
    ctx.fillStyle = getComputedStyle(node).color
    for (let i = 0; i < count; i++) {
      const n = levels.current[levels.current.length - count + i] || 0
      const length = Math.max(4, Math.min(h, n ** 0.72 * h))
      ctx.globalAlpha = Math.min(1, 0.28 + n * 3)
      ctx.beginPath()
      ctx.roundRect(
        Math.round(i * w + w / 4),
        Math.round((h - length) / 2),
        Math.round(w / 2),
        Math.round(length),
        2,
      )
      ctx.fill()
    }
  }, [input, step, count])
  return <canvas aria-hidden="true" ref={canvas} width={count * 8} height={72} className="meter" />
}

const statusText = (live: Live) =>
  live.paused
    ? 'Paused'
    : {
        recording: 'Recording',
        preparing: 'Starting microphone',
        transcribing: 'Transcribing',
        cleaning: 'Formatting',
        importing: 'Transcribing file',
      }[live.phase]

function LiveText({ live }: { live: Live }) {
  const text = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = text.current
    if (node) node.scrollTop = node.scrollHeight
  }, [live.tentative, live.committed])
  if (!live.committed && !live.tentative) return null
  return (
    <div className="live-text" dir="auto" ref={text}>
      {live.committed}
      <span>{live.tentative}</span>
    </div>
  )
}

export function FloatingRecorder() {
  const [data, setData] = useState<{ live: Live; mini: boolean; shortcut: string } | null>(null)
  useEffect(
    () =>
      window.recorder.onLive((live, mini, shortcut) => setData(live ? { live, mini, shortcut } : null)),
    [],
  )
  if (!data) return null
  const { live, mini, shortcut } = data
  const send = (action: Action) => () => window.recorder.action(action)
  const recording = live.phase === 'recording'
  const active = recording && !live.paused
  const voice = <Meter input={live.level} step={live.elapsed} count={mini ? 20 : 84} />
  const destination =
    live.phase === 'cleaning' ? formatterName(live.formatter) : live.model + ' · On device'
  if (mini)
    return (
      <main
        className="mini-recorder"
        title={statusText(live) + ' · ' + destination}
        onDoubleClick={send('expand')}
      >
        {active ? (
          <i className="live-dot" />
        ) : recording ? (
          <CirclePause size={15} />
        ) : (
          <LoaderCircle className="spin" size={14} />
        )}
        {voice}
        {recording && (
          <IconButton label="Stop recording" icon={Square} size={14} onClick={send('stop')} />
        )}
        <IconButton label="Expand recorder" icon={Maximize2} size={14} onClick={send('expand')} />
        <IconButton label="Cancel" icon={X} size={15} onClick={send('cancel')} />
      </main>
    )
  return (
    <main className="classic-recorder">
      <div className="recorder-caption">
        {active ? (
          <i className="live-dot" />
        ) : recording ? (
          <CirclePause size={12} />
        ) : (
          <LoaderCircle className="spin" size={12} />
        )}
        {statusText(live)} · {duration(live.elapsed)}{' '}
        <span className="quiet ellipsis">{destination}</span>
        <IconButton icon={EyeOff} label="Hide recorder" size={13} onClick={send('hide')} />
        <IconButton icon={Minimize2} label="Mini recorder" size={13} onClick={send('mini')} />
      </div>
      <LiveText live={live} />
      {voice}
      <div className="recorder-actions">
        <span className="mode-name">
          <MessageCircle size={14} fill="currentColor" />
          {live.kind === 'meeting' ? 'Meeting' : live.mode}
        </span>
        {recording && (
          <>
            <IconButton
              icon={live.paused ? Play : CirclePause}
              label={live.paused ? 'Resume' : 'Pause'}
              onClick={send('toggle-pause')}
            />
            <button onClick={send('stop')}>
              Stop {shortcut && <Keys shortcut={shortcut} mac={window.recorder.mac} />}
            </button>
          </>
        )}
        {live.phase === 'cleaning' && <button onClick={send('skip')}>Use original</button>}
        <button onClick={send('cancel')}>
          Cancel <kbd>esc</kbd>
        </button>
      </div>
    </main>
  )
}

export function Activity({ inline = false }: { inline?: boolean }) {
  const live = useLive()
  if (!live) return null
  const recording = live.phase === 'recording'
  return (
    <section
      className={'activity group ' + (inline ? 'inline' : '')}
      aria-label="Current transcription"
      onMouseDown={(event) => {
        if (inline && (event.target as Element).closest('button')) event.preventDefault()
      }}
    >
      <div className="line">
        {recording ? (
          live.paused ? (
            <CirclePause size={13} />
          ) : (
            <i className="live-dot" />
          )
        ) : (
          <LoaderCircle className="spin" size={14} />
        )}
        <strong>{statusText(live)}</strong>
        <span className="quiet">
          {live.phase === 'importing' ? Math.round(live.progress * 100) + '%' : duration(live.elapsed)}
        </span>
        <span className="dim ellipsis">{live.model} · On device</span>
        <span className="spacer" />
        {recording && (
          <>
            <IconButton
              icon={live.paused ? Play : CirclePause}
              label={live.paused ? 'Resume' : 'Pause'}
              onClick={() => void client.capture.pause()}
            />
            <button className="pill primary" onClick={() => void client.capture.stop()}>
              <Square size={10} fill="currentColor" />
              Stop
            </button>
          </>
        )}
        {live.phase === 'cleaning' && (
          <button className="pill" onClick={() => client.capture.skip()}>
            Use original
          </button>
        )}
        <button className="pill" onClick={() => client.capture.cancel()}>
          Cancel
        </button>
      </div>
      {live.phase === 'importing' && <progress max={1} value={live.progress} />}
      {live.tentative || live.committed ? (
        <LiveText live={live} />
      ) : (
        recording && (
          <div className="meter-row">
            <AudioLines size={16} />
            <Meter input={live.level} step={live.elapsed} count={96} />
          </div>
        )
      )}
    </section>
  )
}
