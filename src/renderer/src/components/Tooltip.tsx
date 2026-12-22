import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatKey } from '../lib/keys'

interface TipOptions {
  /** What the control does right now, or why it is disabled. */
  text?: string | undefined
  keys?: string | undefined
  /** For rows of content, which people move across all the time. Waits a little longer. */
  slow?: boolean
  /** Shows it next to the element instead of below, so the rows underneath stay readable. */
  beside?: boolean
}

/** Props that give any element a tooltip. An empty title shows only the text. */
export function tip(title: string, { text, keys, slow, beside }: TipOptions = {}) {
  return {
    'data-tip': title,
    'data-tip-text': text || undefined,
    'data-tip-keys': keys,
    'data-tip-slow': slow || undefined,
    'data-tip-beside': beside || undefined
  }
}

const DELAY = 100
const SLOW_DELAY = 350
/** After one tooltip closes, the next opens at once for this long. */
const WARM = 400
const GAP = 7
const EDGE = 8

interface Shown {
  anchor: HTMLElement
  title: string
  text: string | undefined
  keys: string | undefined
}

function read(anchor: HTMLElement): Shown | null {
  const { tip: title, tipText: text, tipKeys: keys } = anchor.dataset
  return title === undefined || !(title || text) ? null : { anchor, title, text, keys }
}

const anchorOf = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>('[data-tip]') : null

/**
 * Shows the tooltip of whatever has the pointer or the keyboard focus. There is one for the whole
 * window, which listens on the document, so long lists do not pay for it.
 */
export function Tooltips() {
  const [shown, setShown] = useState<Shown | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let anchor: HTMLElement | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let open = false
    let closedAt = -Infinity
    let tabbed = false
    let position = ''

    const close = (): void => {
      clearTimeout(timer)
      if (!open) return
      open = false
      closedAt = performance.now()
      observer.disconnect()
      setShown(null)
    }
    const show = (): void => {
      const next = anchor?.isConnected ? read(anchor) : null
      if (!next) return close()
      open = true
      setShown(next)
      observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['data-tip', 'data-tip-text'] })
    }
    // The element can change or go away while its tooltip is open, for example after a refresh.
    const observer = new MutationObserver((changes) => {
      if (changes.every((change) => box.current?.contains(change.target))) return
      const next = anchor?.isConnected ? read(anchor) : null
      if (!next) return close()
      setShown((old) => (old && old.anchor === next.anchor && old.title === next.title && old.text === next.text ? old : next))
    })
    const enter = (next: HTMLElement | null): void => {
      // Nothing changes while the pointer stays on one element, also after a click has closed its tooltip.
      if (next === anchor) return
      const warm = open || performance.now() - closedAt < WARM
      anchor = next
      if (!next) return close()
      const slow = next.dataset.tipSlow !== undefined
      if (warm && !slow) {
        clearTimeout(timer)
        return show()
      }
      close()
      timer = setTimeout(show, slow ? SLOW_DELAY : DELAY)
    }

    const listeners: [string, (event: Event) => void][] = [
      ['pointerover', (event) => {
        const { pointerType, buttons, target, clientX, clientY } = event as PointerEvent
        if (pointerType === 'touch' || buttons !== 0) return
        const next = anchorOf(target)
        // Things also move under a resting pointer, for example when a dialog closes or a list scrolls.
        const resting = position === `${clientX},${clientY}`
        enter(resting && next !== anchor ? null : next)
      }],
      ['pointermove', (event) => (position = `${(event as PointerEvent).clientX},${(event as PointerEvent).clientY}`)],
      ['pointerout', (event) => (event as PointerEvent).relatedTarget === null && enter(null)],
      ['pointerdown', () => { tabbed = false; close() }],
      ['keydown', (event) => {
        const { key } = event as KeyboardEvent
        if (['Shift', 'Control', 'Alt', 'Meta'].includes(key)) return
        tabbed = key === 'Tab'
        close()
      }],
      // Focus also moves when a dialog closes. Only a Tab press means that someone is looking around.
      ['focusin', (event) => tabbed && enter(anchorOf(event.target))],
      ['focusout', () => tabbed && enter(null)],
      ['scroll', (event) => anchor && event.target instanceof Node && event.target.contains(anchor) && close()],
      ['dragstart', close]
    ]
    for (const [name, listener] of listeners) document.addEventListener(name, listener, true)
    window.addEventListener('blur', close)
    return () => {
      close()
      for (const [name, listener] of listeners) document.removeEventListener(name, listener, true)
      window.removeEventListener('blur', close)
    }
  }, [])

  useLayoutEffect(() => {
    const element = box.current
    if (!element || !shown) return
    // The popover layer is above everything, including modal dialogs.
    element.showPopover()
    const { anchor, text } = shown
    const at = anchor.getBoundingClientRect()
    const { offsetWidth: width, offsetHeight: height } = element
    let x = at.left + at.width / 2 - width / 2
    let y = at.bottom + GAP
    if (anchor.dataset.tipBeside !== undefined) {
      x = at.right + GAP
      if (x + width > innerWidth - EDGE) x = at.left - GAP - width
      y = at.top + at.height / 2 - height / 2
    } else if (y + height > innerHeight - EDGE) y = at.top - GAP - height
    element.style.left = `${Math.round(Math.max(EDGE, Math.min(x, innerWidth - EDGE - width)))}px`
    element.style.top = `${Math.round(Math.max(EDGE, Math.min(y, innerHeight - EDGE - height)))}px`
    if (!text) return
    // In a row, the button inside has the focus. Screen readers read the description of that.
    const focused = document.activeElement
    const described = focused && anchor.contains(focused) ? focused : anchor
    described.setAttribute('aria-describedby', 'tooltip-text')
    return () => described.removeAttribute('aria-describedby')
  }, [shown])
  useLayoutEffect(() => {
    if (!shown) box.current?.hidePopover()
  }, [shown])

  return (
    <div ref={box} className="tooltip" role="tooltip" popover="manual">
      {shown?.title && (
        <div className="tooltip-title">
          <span>{shown.title}</span>
          {shown.keys && <kbd>{formatKey(shown.keys)}</kbd>}
        </div>
      )}
      {shown?.text && <div id="tooltip-text" className="tooltip-text">{shown.text}</div>}
    </div>
  )
}
