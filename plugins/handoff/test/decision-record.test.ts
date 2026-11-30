import { describe, expect, test } from 'claude-code/testing'

import { recordFromEvaluation, snapshotTrigger, type Evaluation, type RecordSessionFields } from '../hooks/decision-record'

const NOW = Date.UTC(2026, 9, 11, 12, 0, 0)

const state: RecordSessionFields = {
  mode: 'act',
  setting: 'ask',
  threshold: 150000,
  engineVersion: '2.1.295',
  contextTokens: 200000,
  cacheReadTokens: 180000,
}

const evaluation: Evaluation = {
  point: 'turn-end',
  signal: 'strong',
  isBusy: false,
  contextTokens: 200000,
  cacheReadTokens: 180000,
  effectiveMode: 'act',
  action: 'advised',
}

const heldFields = { held_groups: 1, held_unattended: false, handoff_unattended: true, held_restore: 'in_box' } as const

describe('recordFromEvaluation', () => {
  test('It records next_task submitted when the evaluation has it', () => {
    const { trigger_values } = recordFromEvaluation(state, { ...evaluation, action: 'cleared', nextTask: 'submitted' }, NOW, 'abc')
    expect(trigger_values).toMatchObject({ next_task: 'submitted' })
  })

  test('It records next_task pending when the evaluation has it', () => {
    const { trigger_values } = recordFromEvaluation(state, { ...evaluation, action: 'cleared', nextTask: 'pending' }, NOW, 'abc')
    expect(trigger_values).toMatchObject({ next_task: 'pending' })
  })

  test('It writes no next_task when the evaluation has none', () => {
    const { trigger_values } = recordFromEvaluation(state, evaluation, NOW, 'abc')
    expect(trigger_values).not.toHaveProperty('next_task')
  })

  test('It records the floor as floor_tokens when the evaluation has one', () => {
    const { trigger_values } = recordFromEvaluation(state, { ...evaluation, floorTokens: 168_000 }, NOW, 'abc')
    expect(trigger_values).toMatchObject({ floor_tokens: 168_000 })
  })

  test('It leaves floor_tokens out when the evaluation has no floor', () => {
    const { trigger_values } = recordFromEvaluation(state, evaluation, NOW, 'abc')
    expect(trigger_values).not.toHaveProperty('floor_tokens')
  })

  test('It maps the evaluation and state onto the record fields', () => {
    expect(recordFromEvaluation(state, evaluation, NOW, 'abc')).toEqual({
      ts: '2026-10-11T12:00:00.000Z',
      session_id: 'abc',
      component: 'handoff',
      mode: 'active',
      action: 'advised',
      engine_version: '2.1.295',
      trigger_values: {
        point: 'turn-end',
        signal: 'strong',
        context_tokens: 200000,
        threshold: 150000,
        is_background_busy: false,
        setting: 'ask',
        cache_read_tokens: 180000,
        effective_mode: 'act',
      },
    })
  })

  const BASE_VALUES = {
    point: 'turn-end',
    signal: 'strong',
    context_tokens: 200000,
    threshold: 150000,
    is_background_busy: false,
    setting: 'ask',
    cache_read_tokens: 180000,
    effective_mode: 'act',
  } as const

  const optionalFields: ReadonlyArray<{ name: string; extra: Partial<Evaluation>; expected: object }> = [
    { name: 'a reason', extra: { reason: 'backoff' }, expected: { reason: 'backoff' } },
    { name: 'a fork reason', extra: { forkReason: 'nothing-to-fork' }, expected: { fork_reason: 'nothing-to-fork' } },
    { name: 'a note delivery', extra: { note: 'in_box' }, expected: { note: 'in_box' } },
    { name: 'held fields', extra: { heldFields }, expected: heldFields },
    { name: 'cleared_by person', extra: { clearedBy: 'person' }, expected: { cleared_by: 'person' } },
    { name: 'compacted_before_clear', extra: { compactedBeforeClear: true }, expected: { compacted_before_clear: true } },
    { name: 'late_turn', extra: { lateTurn: true }, expected: { late_turn: true } },
    { name: 'cleared_by handoff', extra: { clearedBy: 'handoff' }, expected: { cleared_by: 'handoff' } },
    { name: 'second_clear', extra: { hasSecondClear: true }, expected: { second_clear: true } },
    { name: 'delivery_session_id', extra: { noteSessionId: 'session-b' }, expected: { delivery_session_id: 'session-b' } },
  ]
  for (const { name, extra, expected } of optionalFields) {
    test(`It adds ${name} to trigger_values and nothing else when the evaluation has it`, () => {
      const { trigger_values } = recordFromEvaluation(state, { ...evaluation, ...extra }, NOW, 'abc')
      expect(trigger_values).toEqual({ ...BASE_VALUES, ...expected })
    })
  }

  // register.tsx passes compactedBeforeClear: false (not undefined) whenever no compaction ran before the clear.
  const absentFields: ReadonlyArray<{ name: string; extra: Partial<Evaluation> }> = [
    { name: 'compactedBeforeClear is false', extra: { compactedBeforeClear: false } },
    { name: 'lateTurn is false', extra: { lateTurn: false } },
    { name: 'hasSecondClear is false', extra: { hasSecondClear: false } },
    { name: 'noteSessionId is undefined', extra: { noteSessionId: undefined } },
    { name: 'clearedBy is undefined', extra: { clearedBy: undefined } },
    { name: 'reason is undefined', extra: { reason: undefined } },
    { name: 'forkReason is undefined', extra: { forkReason: undefined } },
    { name: 'note is undefined', extra: { note: undefined } },
    { name: 'heldFields is undefined', extra: { heldFields: undefined } },
  ]
  for (const { name, extra } of absentFields) {
    test(`It returns only the base trigger_values when ${name}`, () => {
      const { trigger_values } = recordFromEvaluation(state, { ...evaluation, ...extra }, NOW, 'abc')
      expect(trigger_values).toEqual(BASE_VALUES)
    })
  }

  const clearedHeld = { held_groups: 0, held_unattended: false, handoff_unattended: false, held_other_delivery: 'none' } as const

  // One row per DecisionAction, each with the fields that record type carries in register.tsx.
  const recordTypes: ReadonlyArray<{ action: Evaluation['action']; extra: Partial<Evaluation>; mode: string; values: object }> = [
    { action: 'none', extra: { reason: 'background_busy', compactedBeforeClear: true }, mode: 'active', values: { reason: 'background_busy', compacted_before_clear: true } },
    { action: 'advised', extra: {}, mode: 'active', values: {} },
    {
      action: 'cleared',
      extra: { note: 'appended', clearedBy: 'person', compactedBeforeClear: false, heldFields: clearedHeld },
      mode: 'active',
      values: { note: 'appended', cleared_by: 'person', ...clearedHeld },
    },
    { action: 'compacted', extra: {}, mode: 'active', values: {} },
    { action: 'untested_engine', extra: {}, mode: 'active', values: {} },
  ]
  for (const { action, extra, mode, values } of recordTypes) {
    test(`It builds the ${action} record with its own trigger_values`, () => {
      const record = recordFromEvaluation(state, { ...evaluation, action, ...extra }, NOW, 'abc')
      expect(record).toEqual({
        ts: '2026-10-11T12:00:00.000Z',
        session_id: 'abc',
        component: 'handoff',
        mode,
        action,
        engine_version: '2.1.295',
        trigger_values: { ...BASE_VALUES, ...values },
      })
    })
  }

  test('It reads the threshold and setting from the state', () => {
    const { trigger_values } = recordFromEvaluation({ ...state, threshold: 99000, setting: 'off' }, evaluation, NOW, 'abc')
    expect(trigger_values).toMatchObject({ threshold: 99000, setting: 'off' })
  })

  test('It reads the effective mode from the evaluation, not the state', () => {
    const offState: RecordSessionFields = { ...state, mode: 'off' }
    const { trigger_values } = recordFromEvaluation(offState, evaluation, NOW, 'abc')
    expect(trigger_values.effective_mode).toBe('act')
  })

  test('It marks a none action in off mode as shadow', () => {
    const record = recordFromEvaluation(state, { ...evaluation, action: 'none', effectiveMode: 'off' }, NOW, 'abc')
    expect(record.mode).toBe('shadow')
  })

  test('It marks a none action decided in act as active when the state has since fallen to off', () => {
    const offState: RecordSessionFields = { ...state, mode: 'off' }
    const record = recordFromEvaluation(offState, { ...evaluation, action: 'none', effectiveMode: 'act' }, NOW, 'abc')
    expect(record.mode).toBe('active')
  })
})

describe('snapshotTrigger', () => {
  test('It copies the point, signal and busy flag and reads the sizes from the state', () => {
    expect(snapshotTrigger(state, 'prompt', 'weak', true)).toEqual({
      point: 'prompt',
      signal: 'weak',
      isBusy: true,
      contextTokens: 200000,
      cacheReadTokens: 180000,
      effectiveMode: 'act',
    })
  })

  test('It reads the effective mode from the state at the time of the snapshot', () => {
    expect(snapshotTrigger({ ...state, mode: 'off' }, 'prompt', 'weak', false).effectiveMode).toBe('off')
  })
})
