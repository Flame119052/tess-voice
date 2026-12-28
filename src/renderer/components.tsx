import {
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react'
import {
  AudioLines,
  ChevronsUpDown,
  CircleHelp,
  CodeXml,
  List,
  Mail,
  MessageCircle,
  NotebookPen,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { Mode } from '../shared/preferences.js'
import { client } from './client.js'

export function IconButton({
  icon: Icon,
  label,
  size = 15,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; size?: number }) {
  return (
    <button
      type="button"
      className={'icon-button ' + className}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon size={size} />
    </button>
  )
}

export function Wordmark() {
  return (
    <span className="wordmark">
      <svg width="15" height="15" viewBox="0 0 100 100" aria-hidden="true">
        <path
          d="M12 43V58 M31 27V73 M50 10V90 M69 32V68 M88 42V58"
          stroke="currentColor"
          strokeWidth="10"
          strokeLinecap="round"
        />
      </svg>
      Tess Voice
    </span>
  )
}

export function ModeIcon({ mode, size = 15 }: { mode: Mode; size?: number }) {
  const Icon =
    mode.id === 'code'
      ? CodeXml
      : {
          dictation: MessageCircle,
          email: Mail,
          note: NotebookPen,
          message: MessageCircle,
          list: List,
          verbatim: AudioLines,
        }[mode.style]
  return <Icon size={size} fill={Icon === MessageCircle ? 'currentColor' : 'none'} />
}

const macSymbols: Record<string, string> = {
  Alt: '⌥',
  Control: '⌃',
  Shift: '⇧',
  Command: '⌘',
  RightCommand: 'Right ⌘',
  RightOption: 'Right ⌥',
  Fn: 'fn',
  Enter: '↩',
}
export function Keys({ shortcut, mac = true }: { shortcut: string; mac?: boolean }) {
  if (!shortcut) return <span className="dim">Not set</span>
  return (
    <span className="keys">
      {shortcut.split('+').map((key) => (
        <kbd key={key}>
          {mac ? macSymbols[key] || key : key === 'Control' ? 'Ctrl' : key === 'Command' ? 'Super' : key}
        </kbd>
      ))}
    </span>
  )
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      role="switch"
      aria-label={label}
      aria-checked={checked}
      className="switch"
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  )
}

export function Select({ children, className = '', ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={'select ' + className}>
      <select {...rest}>{children}</select>
      <ChevronsUpDown size={12} />
    </span>
  )
}

export function Row({
  label,
  description,
  children,
  hint,
}: {
  label: ReactNode
  description?: ReactNode
  children: ReactNode
  hint?: string
}) {
  return (
    <div className="row">
      <div className="row-label">
        <div>
          {label}
          {hint && (
            <button
              className="hint"
              type="button"
              title={hint}
              aria-label={hint}
              onClick={() => client.toast(hint)}
            >
              <CircleHelp size={12} />
            </button>
          )}
        </div>
        {description && <small>{description}</small>}
      </div>
      {children}
    </div>
  )
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { id: T; label: ReactNode }[]
  value: T
  onChange: (id: T) => void
  label: string
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          type="button"
          key={option.id}
          aria-pressed={option.id === value}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function SearchBox({
  value,
  onChange,
  placeholder = 'Search',
  onClose,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  onClose?: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus()
  }, [])
  return (
    <div className="search">
      <Search size={14} />
      <input
        data-autofocus
        ref={input}
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            onChange('')
            onClose?.()
          }
        }}
      />
      {(value || onClose) && (
        <IconButton
          icon={X}
          size={13}
          label="Clear search"
          onClick={() => {
            onChange('')
            onClose?.()
          }}
        />
      )}
    </div>
  )
}

export function Sheet({
  title,
  children,
  className = '',
  dismiss = () => client.dismiss(),
  hideTitle = false,
}: {
  title: string
  children: ReactNode
  className?: string
  dismiss?: () => void
  hideTitle?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const initial = dialog.querySelector<HTMLElement>('[data-autofocus]')
    initial?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      ref={ref}
      className={'sheet ' + className}
      onCancel={(event) => {
        event.preventDefault()
        dismiss()
      }}
      onClick={(event) => {
        const r = ref.current?.getBoundingClientRect()
        if (
          event.target === ref.current &&
          r &&
          (event.clientX < r.x ||
            event.clientX > r.right ||
            event.clientY < r.y ||
            event.clientY > r.bottom)
        )
          dismiss()
      }}
    >
      {!hideTitle && (
        <header>
          <h2>{title}</h2>
          <IconButton icon={X} label="Close" onClick={dismiss} />
        </header>
      )}
      {children}
    </dialog>
  )
}

export function PaneTitle({
  children,
  info,
  actions,
}: {
  children: ReactNode
  info?: string
  actions?: ReactNode
}) {
  return (
    <header className="pane-title">
      <h1>{children}</h1>
      {info && (
        <button className="hint" title={info} aria-label={info} onClick={() => client.toast(info)}>
          <CircleHelp size={13} />
        </button>
      )}
      <div className="toolbar">{actions}</div>
    </header>
  )
}
