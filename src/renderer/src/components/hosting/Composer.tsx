import { useEffect, useRef, useState } from 'react'
import { formatKey } from '../../lib/keys'

/** Text that has not been sent, by what it is about. It outlives the view, so looking something up does not lose it. */
const unsent = new Map<string, string>()

interface ComposerProps {
  /** What the text is about. */
  id: string
  label: string
  placeholder: string
  submit: string
  /** Sends the text. Returns whether that worked. */
  onSend: (text: string) => Promise<boolean>
  onCancel?: () => void
  autoFocus?: boolean
}

export function Composer({ id, label, placeholder, submit, onSend, onCancel, autoFocus }: ComposerProps) {
  const [text, setText] = useState(() => unsent.get(id) ?? '')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    if (autoFocus) input.current?.focus({ preventScroll: true })
    return () => void (alive.current = false)
  }, [autoFocus])

  const write = (value: string): void => {
    if (value) unsent.set(id, value)
    else unsent.delete(id)
    if (alive.current) setText(value)
  }
  const send = async (): Promise<void> => {
    if (busy || !text.trim()) return
    setBusy(true)
    if (await onSend(text)) write('')
    if (alive.current) setBusy(false)
  }
  return (
    <div className="composer">
      <textarea
        ref={input}
        rows={3}
        value={text}
        disabled={busy}
        aria-label={label}
        placeholder={placeholder}
        onChange={(event) => write(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            // This is also the shortcut to commit.
            event.stopPropagation()
            void send()
          } else if (event.key === 'Escape') {
            event.stopPropagation()
            if (onCancel) onCancel()
            else event.currentTarget.blur()
          }
        }}
      />
      <div className="composer-foot">
        <span className="muted">Markdown · {formatKey('mod+enter')} to send</span>
        {onCancel && <button type="button" className="button is-small" onClick={onCancel}>Cancel</button>}
        <button type="button" className="button is-small is-primary" disabled={busy || !text.trim()} onClick={() => void send()}>{busy ? 'Sending' : submit}</button>
      </div>
    </div>
  )
}
