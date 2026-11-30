import type { ThriftClearNextTaskResult, ThriftSetNextTaskResult } from '../types'
import type { SessionState } from './session-state'

type NextTaskState = Pick<SessionState, 'pendingNextTask'>

// The text arrives from another plugin as whatever it passed, so it is checked here. Blank text is refused, not stored.
export const setNextTask = (state: NextTaskState, text: unknown): ThriftSetNextTaskResult => {
  if (typeof text !== 'string' || text.trim() === '') return { accepted: false, replaced: false }
  const replaced = state.pendingNextTask !== null
  state.pendingNextTask = text
  return { accepted: true, replaced }
}

export const clearNextTask = (state: NextTaskState): ThriftClearNextTaskResult => {
  const cleared = state.pendingNextTask !== null
  state.pendingNextTask = null
  return { cleared }
}

// Dropped only if it is still the task that was submitted: one set while the submit ran is a newer task and stays pending.
export const settleSubmittedNextTask = (state: NextTaskState, submitted: string): void => {
  if (state.pendingNextTask === submitted) state.pendingNextTask = null
}

export type NextTaskOutcome = 'submitted' | 'pending'
