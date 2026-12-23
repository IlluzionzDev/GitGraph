import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useRef } from 'react'
import { app, onEvent } from '../lib/api'
import { useDark } from '../lib/theme'
import { getApp, setApp, useRepoPath } from '../store/state'
import { onTabClosed } from '../store/tabs'
import { showError } from '../store/ui'

const PALETTES = {
  dark: {
    background: '#14171c', foreground: '#d5dbe5', cursor: '#4aa8ff', selectionBackground: '#2c4a68',
    black: '#3a4250', red: '#f47386', green: '#4ccb8d', yellow: '#f2b04a', blue: '#4aa8ff', magenta: '#d977e0', cyan: '#2cc7d4', white: '#d5dbe5',
    brightBlack: '#6b7788', brightRed: '#ff93a3', brightGreen: '#74e0ab', brightYellow: '#ffc874', brightBlue: '#80c2ff', brightMagenta: '#eb9ff0', brightCyan: '#6be0ea', brightWhite: '#ffffff'
  },
  light: {
    background: '#ffffff', foreground: '#28303c', cursor: '#0b6bcb', selectionBackground: '#b6d7f8',
    black: '#28303c', red: '#c22f4b', green: '#16794a', yellow: '#94590a', blue: '#0b6bcb', magenta: '#a63bb0', cyan: '#0b7683', white: '#5b6777',
    brightBlack: '#7d8898', brightRed: '#cf3560', brightGreen: '#1a8a55', brightYellow: '#b86a00', brightBlue: '#2b84dd', brightMagenta: '#bb54c5', brightCyan: '#0b8593', brightWhite: '#28303c'
  }
}

interface Session {
  terminal: Terminal
  fit: FitAddon
  element: HTMLDivElement
  id: number | null
}
/** Terminals keep running while hidden or while another tab is open. */
const sessions = new Map<string, Session>()

/** Makes a terminal. It starts its shell once it is on screen and knows its size. */
function startSession(path: string): Session {
  const terminal = new Terminal({
    fontFamily: "'JetBrains Mono Variable', Menlo, Consolas, monospace",
    fontSize: 12,
    lineHeight: 1.25,
    cursorBlink: true,
    scrollback: 5000,
    macOptionIsMeta: true
  })
  const fit = new FitAddon()
  terminal.loadAddon(fit)
  const element = document.createElement('div')
  element.className = 'terminal-host'
  const session: Session = { terminal, fit, element, id: null }
  sessions.set(path, session)
  terminal.onData((data) => session.id !== null && void app.terminalWrite(session.id, data))
  terminal.onResize(({ cols, rows }) => session.id !== null && void app.terminalResize(session.id, cols, rows))
  return session
}

function endSession(path: string): void {
  const session = sessions.get(path)
  if (!session) return
  if (session.id !== null) void app.terminalClose(session.id)
  session.terminal.dispose()
  sessions.delete(path)
}

onTabClosed(endSession)
onEvent('terminal-data', ({ id, data }) => {
  for (const session of sessions.values()) if (session.id === id) session.terminal.write(data)
})
onEvent('terminal-exit', ({ id }) => {
  for (const [path, session] of sessions) {
    if (session.id !== id) continue
    session.id = null
    endSession(path)
    if (getApp().active === path) setApp({ bottom: null })
  }
})

export default function TerminalPane() {
  const path = useRepoPath()
  const dark = useDark()
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const parent = host.current
    if (!parent) return
    const existing = sessions.get(path)
    const session = existing ?? startSession(path)
    parent.append(session.element)
    if (!existing) session.terminal.open(session.element)
    session.fit.fit()
    session.terminal.focus()
    if (!existing) {
      app
        .terminalOpen(path, session.terminal.cols, session.terminal.rows)
        .then((id) => {
          // The tab can have been closed in the meantime.
          if (sessions.get(path) === session) session.id = id
          else void app.terminalClose(id)
        })
        .catch((error: unknown) => {
          endSession(path)
          setApp({ bottom: null })
          showError(error)
        })
    }
    const observer = new ResizeObserver(() => session.fit.fit())
    observer.observe(parent)
    return () => {
      observer.disconnect()
      session.element.remove()
    }
  }, [path])
  useEffect(() => {
    const session = sessions.get(path)
    if (session) session.terminal.options.theme = dark ? PALETTES.dark : PALETTES.light
  }, [dark, path])
  return <div className="terminal" ref={host} />
}
