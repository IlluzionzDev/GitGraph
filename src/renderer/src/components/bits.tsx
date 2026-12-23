import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { initials, splitPath } from '../lib/format'
import { formatKey } from '../lib/keys'
import { commandKeys } from '../store/commands'
import { tip } from './Tooltip'

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  /** Explains the button in its tooltip, under the label. */
  hint?: string | undefined
  /** Command whose shortcut is shown in the tooltip. */
  command?: string
  active?: boolean
  children: ReactNode
}

/** The path of a file, with the emphasis on its name. */
export function FileTitle({ path }: { path: string }) {
  const { dir, name } = splitPath(path)
  return (
    <span className="file-title" {...tip(path, { slow: true })}>
      {dir && <span className="muted ellipsis">{dir}</span>}
      <span className="ellipsis">{name}</span>
    </span>
  )
}

/** A button with only an icon. The label is its tooltip and accessible name. */
export function IconButton({ label, hint, command, active, className = '', children, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      className={`icon-button ${active ? 'is-active' : ''} ${className}`}
      aria-label={label}
      aria-pressed={active}
      {...tip(label, { text: hint, keys: command && commandKeys(command) })}
      {...rest}
    >
      {children}
    </button>
  )
}

export function Kbd({ keys }: { keys: string }) {
  return <kbd>{formatKey(keys)}</kbd>
}

function hue(text: string): number {
  let hash = 0
  for (const char of text) hash = (hash * 31 + char.codePointAt(0)!) % 360
  return hash
}

export function Avatar({ name, email, size = 28 }: { name: string; email: string; size?: number }) {
  return (
    <span
      className="avatar"
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: size * 0.38, ['--hue' as string]: hue(email.toLowerCase()) }}
    >
      {initials(name)}
    </span>
  )
}

interface SplitterProps {
  direction: 'x' | 'y'
  value: number
  min: number
  max: number
  /** Dragging right or down makes the panel smaller. */
  invert?: boolean
  label: string
  onChange: (value: number) => void
}

export function Splitter({ direction, value, min, max, invert, label, onChange }: SplitterProps) {
  const clamp = (next: number): number => Math.round(Math.min(max, Math.max(min, next)))
  const sign = invert ? -1 : 1
  return (
    <div
      className={`splitter splitter-${direction}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={direction === 'x' ? 'vertical' : 'horizontal'}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={(event) => {
        event.preventDefault()
        event.stopPropagation()
        const element = event.currentTarget
        element.setPointerCapture(event.pointerId)
        const start = direction === 'x' ? event.clientX : event.clientY
        const move = (e: PointerEvent): void =>
          onChange(clamp(value + sign * ((direction === 'x' ? e.clientX : e.clientY) - start)))
        const stop = (): void => {
          element.removeEventListener('pointermove', move)
          element.removeEventListener('pointerup', stop)
          element.removeEventListener('pointercancel', stop)
        }
        element.addEventListener('pointermove', move)
        element.addEventListener('pointerup', stop)
        element.addEventListener('pointercancel', stop)
      }}
      onKeyDown={(event) => {
        const steps: Record<string, number> = { ArrowLeft: -16, ArrowUp: -16, ArrowRight: 16, ArrowDown: 16 }
        const step = steps[event.key]
        if (step === undefined) return
        event.preventDefault()
        event.stopPropagation()
        onChange(clamp(value + sign * step))
      }}
    />
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children}
    </div>
  )
}
