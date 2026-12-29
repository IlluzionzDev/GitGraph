import { createElement, memo, useMemo, type MouseEvent, type ReactNode } from 'react'
import { imageUrl } from '../../../../shared/provider'
import { openLink } from '../../store/actions'
import { openPull, type Host } from '../../store/hosting'

/**
 * Text that people wrote on GitHub, as the HTML that GitHub made of it. It can come from anyone, so
 * nothing in it is trusted: it is read without being loaded, and only what is listed here is built
 * again from scratch.
 */
const TAGS = new Set([
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup', 'small', 'q', 'cite',
  'kbd', 'samp', 'var', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'caption', 'thead', 'tbody', 'tfoot',
  'tr', 'th', 'td', 'details', 'summary', 'span', 'div', 'section', 'mark', 'abbr'
])
/** These hold no text to read. For any other tag, what is inside it is shown. */
const SKIPPED = new Set(['script', 'style', 'template', 'svg', 'math', 'iframe', 'object', 'embed', 'noscript', 'button', 'select', 'textarea', 'head', 'title'])
const EMPTY_TAGS = new Set(['br', 'hr'])
/** Classes that our stylesheet knows. Others could make text look like part of the app. */
const CLASS = /^(?:pl-[\w-]+|blob-(?:code|num)[\w-]*|markdown-alert[\w-]*|contains-task-list|task-list-item|user-mention|team-mention|issue-link)$/
const DEEPEST = 60

function propsOf(element: Element, tag: string): Record<string, unknown> {
  const className = [...element.classList].filter((name) => CLASS.test(name)).join(' ')
  const props: Record<string, unknown> = className ? { className } : {}
  const number = (name: string): number | undefined => {
    const value = Number(element.getAttribute(name))
    return Number.isInteger(value) && value > 0 && value < 1000 ? value : undefined
  }
  if (tag === 'td' || tag === 'th') Object.assign(props, { colSpan: number('colspan'), rowSpan: number('rowspan') })
  if (tag === 'ol') props.start = number('start')
  const align = element.getAttribute('align')
  if (align && /^(left|center|right)$/.test(align)) props.style = { textAlign: align }
  return props
}

function linkTo(address: string | null): string | null {
  if (!address || address.startsWith('#') || !URL.canParse(address, 'https://github.com')) return null
  const url = new URL(address, 'https://github.com')
  return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null
}

function build(node: Node, key: number, onLink: (event: MouseEvent, url: string) => void, depth: number): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue
  if (!(node instanceof Element) || depth > DEEPEST) return null
  const tag = node.localName
  if (SKIPPED.has(tag)) return null
  if (tag === 'img') {
    const [source, alt] = [node.getAttribute('src'), node.getAttribute('alt') ?? '']
    const src = imageUrl(source)
    const width = Number(node.getAttribute('width')) || undefined
    return src ? <img key={key} src={src} alt={alt} width={width} decoding="async" /> : alt
  }
  if (tag === 'input') {
    return node.getAttribute('type') === 'checkbox' ? <input key={key} type="checkbox" checked={node.hasAttribute('checked')} disabled readOnly /> : null
  }
  const children = [...node.childNodes].map((child, i) => build(child, i, onLink, depth + 1))
  if (tag === 'a' || tag === 'video') {
    const url = linkTo(node.getAttribute(tag === 'a' ? 'href' : 'src'))
    if (!url) return <span key={key}>{children}</span>
    return <a key={key} href={url} onClick={(event) => onLink(event, url)}>{tag === 'video' ? 'Watch the video' : children}</a>
  }
  if (!TAGS.has(tag)) return <span key={key}>{children}</span>
  return createElement(tag, { key, ...propsOf(node, tag) }, ...(EMPTY_TAGS.has(tag) ? [] : children))
}

export const RichText = memo(function RichText({ html, host }: { html: string; host: Host }) {
  const { path, project } = host
  const content = useMemo(() => {
    const onLink = (event: MouseEvent, url: string): void => {
      event.preventDefault()
      const number = url.startsWith(`${project.url}/pull/`) && /^\/(\d+)\/?(?:[?#]|$)/.exec(url.slice(project.url.length + 5))?.[1]
      if (number) openPull(path, Number(number), { tab: 'overview' })
      else openLink(url)
    }
    // A document made like this runs nothing and loads nothing.
    const { body } = new DOMParser().parseFromString(html, 'text/html')
    return [...body.childNodes].map((node, i) => build(node, i, onLink, 0))
  }, [html, path, project.url])
  return <div className="rich">{content}</div>
})
