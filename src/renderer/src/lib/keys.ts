export const isMac = navigator.platform.startsWith('Mac')

/** Turns a key press into a name such as `mod+shift+p`. */
export function keyName(event: KeyboardEvent): string {
  const parts: string[] = []
  const mod = isMac ? event.metaKey : event.ctrlKey && event.key !== 'Tab'
  if (mod) parts.push('mod')
  // This one switches tabs, with Ctrl on every system.
  if (event.ctrlKey && (isMac || event.key === 'Tab')) parts.push('ctrl')
  if (event.altKey) parts.push('alt')
  let key = event.key
  // Option changes the character on macOS, so read letters and digits from the physical key.
  const physical = /^(?:Key|Digit)(.)$/.exec(event.code)?.[1]
  if (event.altKey && physical) key = physical
  if (event.code === 'Backquote' && (mod || event.ctrlKey)) key = '`'
  // Shift turns brackets into braces.
  const bracket = { BracketLeft: '[', BracketRight: ']' }[event.code]
  if (mod && event.shiftKey && bracket) key = bracket
  const isSymbol = key.length === 1 && !/[a-z0-9]/i.test(key)
  if (event.shiftKey && !(isSymbol && parts.length === 0)) parts.push('shift')
  parts.push(key.toLowerCase())
  return parts.join('+')
}

const SYMBOLS: Record<string, string> = {
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  enter: isMac ? '↩' : 'Enter',
  escape: 'Esc',
  tab: 'Tab'
}

export function formatKey(name: string): string {
  const parts = name.split('+')
  const labels = parts.map((part) => {
    if (part === 'mod') return isMac ? '⌘' : 'Ctrl'
    if (part === 'shift') return isMac ? '⇧' : 'Shift'
    if (part === 'alt') return isMac ? '⌥' : 'Alt'
    if (part === 'ctrl') return isMac ? '⌃' : 'Ctrl'
    return SYMBOLS[part] ?? (part.length === 1 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1))
  })
  return labels.join(isMac ? '' : '+')
}

export function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches('textarea, select, input:not([type=checkbox]):not([type=radio])'))
  )
}
