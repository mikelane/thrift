import type { ThriftClearNextTaskResult, ThriftSetNextTaskResult } from '../types'
import type { SessionState } from './session-state'

type NextTaskState = Pick<SessionState, 'pendingNextTask'>
type PendingNextTask = NonNullable<SessionState['pendingNextTask']>

// The text arrives from another plugin as whatever it passed, so it is checked here. Blank text is refused, not stored.
export const setNextTask = (state: NextTaskState, text: unknown): ThriftSetNextTaskResult => {
  if (typeof text !== 'string' || text.trim() === '') return { accepted: false, replaced: false }
  const hadPendingTask = state.pendingNextTask !== null
  state.pendingNextTask = { text }
  return { accepted: true, replaced: hadPendingTask }
}

export const clearNextTask = (state: NextTaskState): ThriftClearNextTaskResult => {
  const hadPendingTask = state.pendingNextTask !== null
  state.pendingNextTask = null
  return { cleared: hadPendingTask }
}

// Dropped only if it is still the very task object that was submitted. Each setNextTask makes a new object, so one set while
// the submit ran stays pending even when its text is the same: it is a newer task, and the person asked for it.
export const settleSubmittedNextTask = (state: NextTaskState, submitted: PendingNextTask): void => {
  if (state.pendingNextTask === submitted) state.pendingNextTask = null
}

export type NextTaskOutcome = 'submitted' | 'pending'
