import type { RunState } from '../../shared/provider'

const STATES: Record<string, RunState> = {
  // Of things that have finished.
  success: 'passed',
  failure: 'failed',
  error: 'failed',
  timed_out: 'failed',
  startup_failure: 'failed',
  cancelled: 'cancelled',
  stale: 'cancelled',
  skipped: 'skipped',
  neutral: 'neutral',
  // Someone has to allow it, for example because it comes from a new contributor.
  action_required: 'waiting',
  // Of things that have not.
  in_progress: 'running',
  waiting: 'waiting',
  queued: 'queued',
  requested: 'queued',
  pending: 'queued',
  expected: 'queued'
}

/** Brings together the words that GitHub's APIs use for how something is doing. */
export function runState(status: string, conclusion?: string | null): RunState {
  return STATES[(conclusion || status).toLowerCase()] ?? 'neutral'
}
