import { Check, Cloud, Laptop, Tag } from 'lucide-react'
import { refHint } from '../../lib/hints'
import { checkoutRef } from '../../store/actions'
import { refMenu } from '../../store/menus'
import { openMenu } from '../../store/ui'
import { refDragProps } from '../refDrag'
import { tip } from '../Tooltip'
import type { Label } from './labels'

const KIND_ICON = { local: Laptop, remote: Cloud, tag: Tag }

/** The label of a branch or tag. */
export function Pill({ label, path }: { label: Label; path: string }) {
  const ref = label.refs[0]!
  return (
    <span
      className={`pill ${label.isHead ? 'is-head' : ''} is-${ref.kind}`}
      {...tip(ref.name, { text: refHint(ref, label.isHead), slow: true })}
      onContextMenu={(event) => {
        event.stopPropagation()
        openMenu(event, refMenu(path, ref))
      }}
      onDoubleClick={(event) => {
        event.stopPropagation()
        void checkoutRef(path, ref)
      }}
      {...refDragProps(path, ref)}
    >
      {label.isHead && <Check size={12} strokeWidth={3} />}
      <span className="ellipsis">{label.name}</span>
      {label.refs.map((r) => {
        const Icon = KIND_ICON[r.kind]
        return <Icon key={r.full} size={11} />
      })}
    </span>
  )
}
