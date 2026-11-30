import { describe, expect, test } from 'claude-code/testing'

import { clearNextTask, setNextTask, settleSubmittedNextTask } from '../hooks/next-task'

const stateWith = (text: string | null) => ({ pendingNextTask: text === null ? null : { text } })

describe('setNextTask', () => {
  test('It stores the text and answers accepted without replaced when none was pending', () => {
    const state = stateWith(null)
    expect(setNextTask(state, 'A')).toEqual({ accepted: true, replaced: false })
    expect(state.pendingNextTask).toEqual({ text: 'A' })
  })

  test('It replaces a pending task and answers replaced', () => {
    const state = stateWith('A')
    expect(setNextTask(state, 'B')).toEqual({ accepted: true, replaced: true })
    expect(state.pendingNextTask).toEqual({ text: 'B' })
  })

  test('It keeps the text as given, with its surrounding whitespace', () => {
    const state = stateWith(null)
    setNextTask(state, '  Work on 42\n')
    expect(state.pendingNextTask).toEqual({ text: '  Work on 42\n' })
  })

  test('It refuses the empty text and leaves the pending task', () => {
    const state = stateWith('A')
    expect(setNextTask(state, '')).toEqual({ accepted: false, replaced: false })
    expect(state.pendingNextTask).toEqual({ text: 'A' })
  })

  test('It refuses whitespace-only text, tabs and newlines included', () => {
    expect(setNextTask(stateWith(null), ' \t\n ')).toEqual({ accepted: false, replaced: false })
  })

  test('It refuses a value that is not a string', () => {
    const state = stateWith(null)
    expect(setNextTask(state, 42)).toEqual({ accepted: false, replaced: false })
    expect(state.pendingNextTask).toBeNull()
  })

  test('It refuses an undefined text', () => {
    expect(setNextTask(stateWith(null), undefined)).toEqual({ accepted: false, replaced: false })
  })
})

describe('clearNextTask', () => {
  test('It answers cleared and drops the pending task', () => {
    const state = stateWith('A')
    expect(clearNextTask(state)).toEqual({ cleared: true })
    expect(state.pendingNextTask).toBeNull()
  })

  test('It answers not cleared when none was pending', () => {
    expect(clearNextTask(stateWith(null))).toEqual({ cleared: false })
  })
})

describe('settleSubmittedNextTask', () => {
  test('It drops the task that was submitted', () => {
    const state = stateWith('A')
    settleSubmittedNextTask(state, state.pendingNextTask!)
    expect(state.pendingNextTask).toBeNull()
  })

  test('It keeps a task set while the submit ran', () => {
    const state = stateWith('A')
    const submitted = state.pendingNextTask!
    setNextTask(state, 'B')
    settleSubmittedNextTask(state, submitted)
    expect(state.pendingNextTask).toEqual({ text: 'B' })
  })

  test('It keeps a task set to the same text while the submit ran', () => {
    const state = stateWith('A')
    const submitted = state.pendingNextTask!
    setNextTask(state, 'A')
    settleSubmittedNextTask(state, submitted)
    expect(state.pendingNextTask).toEqual({ text: 'A' })
  })

  test('It leaves an already cleared task cleared', () => {
    const state = stateWith('A')
    const submitted = state.pendingNextTask!
    clearNextTask(state)
    settleSubmittedNextTask(state, submitted)
    expect(state.pendingNextTask).toBeNull()
  })
})
