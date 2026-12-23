import type { RefInfo } from '../../../shared/types'
import { combineItems } from '../store/menus'
import { openMenu } from '../store/ui'

interface Dragged {
  path: string
  ref: RefInfo
}
let dragged: Dragged | null = null

/** Props that let a branch be dragged onto another branch. Shared with the graph's labels. */
export function refDragProps(path: string, ref: RefInfo) {
  const accepts = (): boolean => dragged !== null && dragged.path === path && dragged.ref.full !== ref.full && ref.kind !== 'tag'
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      dragged = { path, ref }
      event.stopPropagation()
      event.dataTransfer.effectAllowed = 'link'
      event.dataTransfer.setData('text/x-ref', ref.full)
    },
    onDragEnd: () => {
      dragged = null
    },
    onDragOver: (event: React.DragEvent) => {
      if (!accepts()) return
      event.preventDefault()
      event.currentTarget.classList.add('is-drop')
    },
    onDragLeave: (event: React.DragEvent) => event.currentTarget.classList.remove('is-drop'),
    onDrop: (event: React.DragEvent) => {
      event.currentTarget.classList.remove('is-drop')
      if (!accepts() || !dragged) return
      openMenu(event, combineItems(path, dragged.ref, ref))
    }
  }
}
