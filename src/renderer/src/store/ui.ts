import type { Settings } from '../../../shared/types'
import { app, errorInfo } from '../lib/api'
import { getApp, setApp, type DialogResult, type DialogSpec, type MenuItem, type Toast } from './state'

let nextId = 1

export function toast(kind: Toast['kind'], title: string, extra: Partial<Pick<Toast, 'detail' | 'action'>> = {}): void {
  const id = nextId++
  setApp((state) => ({ toasts: [...state.toasts.slice(-3), { id, kind, title, ...extra }] }))
  // Problems stay until dismissed. Everything else clears itself.
  if (kind === 'success' || kind === 'info') setTimeout(() => dismissToast(id), extra.action ? 7000 : 3500)
}

export function dismissToast(id: number): void {
  setApp((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }))
}

/** Clears warnings such as "2 files have conflicts" once they no longer apply. */
export function clearWarnings(): void {
  setApp((state) => ({ toasts: state.toasts.filter((t) => t.kind !== 'warning') }))
}

export function showError(error: unknown): void {
  const { message, stderr, command, code } = errorInfo(error)
  if (code === 'cancelled') return
  const detail = [command && `$ ${command}`, stderr].filter(Boolean).join('\n')
  toast('error', message, detail ? { detail } : {})
}

/** Shows a dialog and resolves with the chosen action, or null when it is cancelled. */
export function ask(spec: DialogSpec): Promise<DialogResult | null> {
  getApp().dialog?.resolve(null)
  return new Promise((resolve) => {
    const id = nextId++
    setApp({
      menu: null,
      dialog: {
        id,
        spec,
        resolve: (result) => {
          if (getApp().dialog?.id === id) setApp({ dialog: null })
          resolve(result)
        }
      }
    })
  })
}

export async function confirm(
  title: string,
  body: DialogSpec['body'],
  label: string,
  kind: 'primary' | 'danger' = 'primary'
): Promise<boolean> {
  return (await ask({ title, body, actions: [{ id: 'ok', label, kind }] })) !== null
}

export function openMenu(event: { clientX: number; clientY: number; preventDefault(): void }, items: MenuItem[]): void {
  event.preventDefault()
  if (items.length) setApp({ menu: { x: event.clientX, y: event.clientY, items } })
}

/** Opens a menu below a button. */
export function openMenuBelow(element: Element, items: MenuItem[]): void {
  const box = element.getBoundingClientRect()
  setApp({ menu: { x: box.left, y: box.bottom + 4, items } })
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
let unsaved: Partial<Settings> = {}

/** Applies settings right away and writes them to disk shortly after. */
export function updateSettings(patch: Partial<Settings>): void {
  setApp((state) => ({ settings: { ...state.settings, ...patch } }))
  unsaved = { ...unsaved, ...patch }
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    const changes = unsaved
    unsaved = {}
    app.saveSettings(changes).catch(showError)
  }, 250)
}

export async function copy(text: string, what: string): Promise<void> {
  await app.copyText(text)
  toast('info', `Copied ${what}`)
}
