import { ChevronRight } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { setApp, useApp, type MenuItem } from '../../store/state'
import { Kbd } from '../bits'
import { tip } from '../Tooltip'

function MenuList({ items, x, y, onClose, nested }: { items: MenuItem[]; x: number; y: number; onClose: () => void; nested?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState({ left: x, top: y })
  const [sub, setSub] = useState<{ index: number; x: number; y: number; serial: number } | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const box = element.getBoundingClientRect()
    setPlace({ left: Math.max(4, Math.min(x, innerWidth - box.width - 4)), top: Math.max(4, Math.min(y, innerHeight - box.height - 4)) })
    // The menu itself takes the keys when nothing in it can be chosen.
    ;(element.querySelector<HTMLElement>('button:not(:disabled)') ?? element).focus()
  }, [x, y])
  const closeSub = (): void => {
    ref.current?.querySelector<HTMLElement>('[aria-haspopup][data-open]')?.focus()
    setSub(null)
  }
  const openSub = (index: number, element: Element): void => {
    const box = element.getBoundingClientRect()
    // A new serial remounts the submenu, which moves focus into one that hovering had already opened.
    setSub((old) => ({ index, x: box.right - 2, y: box.top - 5, serial: (old?.serial ?? 0) + 1 }))
  }
  const current = sub === null ? undefined : items[sub.index]
  return (
    <>
      <div
        ref={ref}
        className="menu"
        role="menu"
        tabIndex={-1}
        style={place}
        onKeyDown={(event) => {
          const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')]
          const position = buttons.indexOf(document.activeElement as HTMLElement)
          if (event.key === 'ArrowDown') buttons[(position + 1) % buttons.length]?.focus()
          else if (event.key === 'ArrowUp') buttons.at(position - 1)?.focus()
          else if (event.key === 'ArrowRight') (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[aria-haspopup]')?.click()
          else if (event.key === 'Escape' && sub) closeSub()
          else if (event.key === 'Escape' || (event.key === 'ArrowLeft' && nested)) onClose()
          else return
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        {items.map((item, index) => {
          // Menus are built once and never reordered.
          // eslint-disable-next-line react/no-array-index-key
          if (item === 'separator') return <hr key={index} />
          // eslint-disable-next-line react/no-array-index-key
          if ('heading' in item) return <div key={index} className="menu-heading ellipsis">{item.heading}</div>
          return (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={item.danger ? 'is-danger' : ''}
              aria-haspopup={item.submenu ? 'menu' : undefined}
              data-open={sub?.index === index || undefined}
              {...(item.hint && tip('', { text: item.hint, slow: true, beside: true }))}
              onMouseEnter={(event) => (item.submenu ? openSub(index, event.currentTarget) : setSub(null))}
              onClick={(event) => {
                if (item.submenu) return openSub(index, event.currentTarget)
                setApp({ menu: null })
                item.run?.()
              }}
            >
              <span className="ellipsis">{item.label}</span>
              {item.keys && <Kbd keys={item.keys} />}
              {item.submenu && <ChevronRight size={13} />}
            </button>
          )
        })}
      </div>
      {sub && current && typeof current === 'object' && 'submenu' in current && current.submenu && (
        <MenuList key={sub.serial} items={current.submenu} x={sub.x} y={sub.y} nested onClose={closeSub} />
      )}
    </>
  )
}

export function ContextMenu() {
  const menu = useApp((s) => s.menu)
  const previous = useRef<Element | null>(null)
  useEffect(() => {
    if (menu) return
    if (previous.current instanceof HTMLElement && document.activeElement === document.body) previous.current.focus()
    previous.current = null
  }, [menu])
  if (!menu) return null
  previous.current ??= document.activeElement
  const close = (): void => setApp({ menu: null })
  return (
    <div className="menu-layer" onMouseDown={(e) => e.target === e.currentTarget && close()} onContextMenu={(e) => { e.preventDefault(); close() }}>
      <MenuList key={`${menu.x}:${menu.y}`} items={menu.items} x={menu.x} y={menu.y} onClose={close} />
    </div>
  )
}
