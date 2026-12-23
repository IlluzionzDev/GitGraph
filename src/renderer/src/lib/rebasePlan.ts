import type { RebaseStep } from '../../../shared/types'
import type { PlanItem, RebasePlan } from '../store/state'

/** Finds the message each step should end up with. Items run from oldest to newest. */
export function planSteps(items: PlanItem[]): { steps: RebaseStep[]; messageOf: Map<string, string> } {
  const messageOf = new Map<string, string>()
  const steps: RebaseStep[] = []
  let combined = ''
  for (const item of items) {
    const { sha, action } = item
    if (action === 'drop' || action === 'fixup') {
      steps.push({ sha, action })
      continue
    }
    if (action === 'squash') {
      combined = item.edited ?? `${combined}\n\n${item.message}`
      messageOf.set(sha, combined)
      steps.push({ sha, action, message: combined })
      continue
    }
    combined = action === 'reword' ? (item.edited ?? item.message) : item.message
    if (action === 'reword') messageOf.set(sha, combined)
    steps.push({ sha, action, ...(action === 'reword' && { message: combined }) })
  }
  return { steps, messageOf }
}

/** Says why a plan cannot be started, or returns null. */
export function planProblem({ items }: RebasePlan, branch: string, baseLabel: string): string | null {
  const { steps, messageOf } = planSteps(items.toReversed())
  const oldest = steps.find((step) => step.action !== 'drop')
  if (items.length === 0) return `${branch} has no commits after ${baseLabel}.`
  if (!oldest) return 'Keep at least one commit.'
  if (oldest.action === 'squash' || oldest.action === 'fixup') return 'The oldest commit cannot be squashed, because nothing is below it.'
  return [...messageOf.values()].some((message) => !message.trim()) ? 'Every commit needs a message.' : null
}
