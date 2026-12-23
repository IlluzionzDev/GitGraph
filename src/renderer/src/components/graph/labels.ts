import type { RefInfo } from '../../../../shared/types'

/** One label in the graph. A local branch and its remote copy share a label when they match. */
export interface Label {
  key: string
  name: string
  refs: RefInfo[]
  isHead: boolean
}

/** Groups the visible branches and tags by the commit they point at. */
export function buildLabels(refs: RefInfo[], head: string | null, hidden: string[], solo: string[]): Map<string, Label[]> {
  const bySha = new Map<string, Label[]>()
  const order = { local: 0, remote: 1, tag: 2 }
  const listed = new Set(solo.length > 0 ? solo : hidden)
  const visible = refs.filter((r) => listed.has(r.full) === solo.length > 0)
  for (const ref of visible.toSorted((a, b) => order[a.kind] - order[b.kind])) {
    const labels = bySha.get(ref.sha) ?? []
    bySha.set(ref.sha, labels)
    if (ref.kind === 'remote') {
      const local = labels.find((l) => l.refs[0]?.kind === 'local' && l.refs[0].upstream === ref.name)
      if (local) {
        local.refs.push(ref)
        continue
      }
    }
    const isHead = ref.kind === 'local' && ref.name === head
    const label = { key: ref.full, name: ref.name, refs: [ref], isHead }
    if (isHead) labels.unshift(label)
    else labels.push(label)
  }
  return bySha
}
