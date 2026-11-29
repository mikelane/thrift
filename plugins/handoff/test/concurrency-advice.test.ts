import { describe, expect, test } from 'claude-code/testing'

import type { ThriftAdviseArgs } from '../types'
import { adviseConcurrency, capWorkersAtMax, clampWorkers, normalizeAdviceArgs, unknownAdvice } from '../hooks/concurrency-advice'

const NOW = Date.UTC(2026, 10, 1, 12, 0, 0)
const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000

const resetsIn = (ms: number) => new Date(NOW + ms).toISOString()

const fiveHour = (percentUsed: number, elapsedPercent: number) => ({
  kind: 'five_hour',
  percentUsed,
  resetsAt: resetsIn(5 * HOUR * (1 - elapsedPercent / 100)),
})

const sevenDay = (percentUsed: number, elapsedPercent: number) => ({
  kind: 'seven_day',
  percentUsed,
  resetsAt: resetsIn(7 * 24 * HOUR * (1 - elapsedPercent / 100)),
})

const advise = (args: ThriftAdviseArgs, rateLimits: Parameters<typeof adviseConcurrency>[0]['rateLimits'], measuredAt?: number) =>
  adviseConcurrency({ args, rateLimits, now: NOW, measuredAt })

describe('adviseConcurrency', () => {
  test('It ignores an unrecognized ceiling key and keeps the default of 80', () => {
    const staleKey = { current: 2, ceiling: 50 }
    const advice = adviseConcurrency({ args: staleKey, rateLimits: [fiveHour(60, 40)], now: NOW })
    expect(advice).toMatchObject({ workers: 1, reason: 'step_down', governing: { kind: 'five_hour' } })
    expect(Math.round(advice.governing?.pace ?? 0)).toBe(20)
  })

  test('It answers ceiling for a window at exactly 80 percent when no ceilingPercent is given', () => {
    expect(advise({ current: 2 }, [fiveHour(80, 90)])).toMatchObject({ workers: 0, reason: 'ceiling' })
  })

  test('It does not answer ceiling for a window at 79 percent when no ceilingPercent is given', () => {
    expect(advise({ current: 2 }, [fiveHour(79, 90)]).reason).not.toBe('ceiling')
  })

  test('It returns the count with reason unknown from an empty reading', () => {
    expect(advise({ current: 3, max: 4 }, [])).toEqual({ workers: 3, reason: 'unknown' })
  })

  test('It returns the maximum with reason unknown when current is above it and the reading is empty', () => {
    expect(advise({ current: 9, max: 4 }, [])).toEqual({ workers: 4, reason: 'unknown' })
  })

  test('It keeps a count below min with reason unknown and never raises it', () => {
    expect(advise({ current: 0, min: 2 }, [])).toEqual({ workers: 0, reason: 'unknown' })
  })

  test('It keeps a count below min with reason unknown for a stale reading', () => {
    expect(advise({ current: 1, min: 3 }, [fiveHour(10, 50)], NOW - 6 * MINUTE).workers).toBe(1)
  })

  test('It returns workers 0 and reason ceiling for a spend_limit past 100 under a ceiling argument of 150', () => {
    const limits = [{ kind: 'spend_limit', percentUsed: 105, resetsAt: resetsIn(HOUR) }]
    expect(advise({ current: 2, ceilingPercent: 150 }, limits)).toEqual({ workers: 0, reason: 'ceiling' })
  })

  const paceCases = [
    [20, 50, 3, 'step_up'],
    [60, 40, 1, 'step_down'],
    [50, 50, 2, 'hold'],
  ] as const

  for (const [used, elapsed, workers, reason] of paceCases) {
    test(`It returns workers ${workers} and reason ${reason} for a five_hour window at ${used}% with ${elapsed}% elapsed`, () => {
      expect(advise({ current: 2 }, [fiveHour(used, elapsed)]).workers).toBe(workers)
      expect(advise({ current: 2 }, [fiveHour(used, elapsed)]).reason).toBe(reason)
    })
  }

  test('It names the governing window with its pace', () => {
    const advice = advise({ current: 2 }, [fiveHour(20, 50)])
    expect(advice.governing).toEqual({ kind: 'five_hour', percentUsed: 20, pace: -30 })
  })

  test('It returns the governing window with the highest pace', () => {
    const advice = advise({ current: 2 }, [fiveHour(10, 50), sevenDay(70, 50)])
    expect(advice.reason).toBe('step_down')
    expect(advice.governing?.kind).toBe('seven_day')
  })

  test('It does not ramp above max', () => {
    expect(advise({ current: 4, max: 4 }, [fiveHour(10, 50)]).workers).toBe(4)
  })

  test('It does not step below min', () => {
    expect(advise({ current: 1, min: 1 }, [fiveHour(70, 50)]).workers).toBe(1)
  })

  test('It moves by the step argument', () => {
    expect(advise({ current: 1, step: 2 }, [fiveHour(10, 50)]).workers).toBe(3)
  })

  test('It returns hold for a window with no known length', () => {
    const advice = advise({ current: 2 }, [{ kind: 'other_window', percentUsed: 10, resetsAt: resetsIn(HOUR) }])
    expect(advice).toEqual({ workers: 2, reason: 'hold' })
  })

  test('It returns hold for a known window with no resetsAt', () => {
    expect(advise({ current: 2 }, [{ kind: 'five_hour', percentUsed: 10 }]).reason).toBe('hold')
  })

  test('It returns hold for a window whose resetsAt cannot be parsed', () => {
    expect(advise({ current: 2 }, [{ kind: 'five_hour', percentUsed: 10, resetsAt: 'soon' }]).reason).toBe('hold')
  })

  test('It returns hold for a window that has just begun and so has pace zero against zero use', () => {
    expect(advise({ current: 2 }, [fiveHour(0, 0)]).reason).toBe('hold')
  })

  test('It returns workers 0 and reason ceiling for a window at the ceiling', () => {
    expect(advise({ current: 3 }, [sevenDay(80, 10)])).toEqual({ workers: 0, reason: 'ceiling' })
  })

  test('It does not return reason ceiling for a window just under the ceiling', () => {
    expect(advise({ current: 3 }, [sevenDay(79.9, 10)]).reason).not.toBe('ceiling')
  })

  test('It honors a ceiling argument', () => {
    expect(advise({ current: 3, ceilingPercent: 50 }, [fiveHour(50, 10)]).reason).toBe('ceiling')
  })

  test('It counts an unrecognised kind toward the ceiling', () => {
    expect(advise({ current: 2 }, [{ kind: 'mystery', percentUsed: 95, resetsAt: resetsIn(HOUR) }])).toEqual({ workers: 0, reason: 'ceiling' })
  })

  test('It counts spend_limit toward the ceiling', () => {
    expect(advise({ current: 2 }, [{ kind: 'spend_limit', percentUsed: 95, resetsAt: resetsIn(HOUR) }]).reason).toBe('ceiling')
  })

  test('It gives spend_limit under the ceiling no pace', () => {
    const advice = advise({ current: 2 }, [{ kind: 'spend_limit', percentUsed: 10, resetsAt: resetsIn(HOUR) }])
    expect(advice).toEqual({ workers: 2, reason: 'hold' })
  })

  test('It does not treat a window past its resetsAt as over the ceiling', () => {
    const advice = advise({ current: 2 }, [{ kind: 'five_hour', percentUsed: 90, resetsAt: resetsIn(-MINUTE) }])
    expect(advice.reason).not.toBe('ceiling')
  })

  test('It does not treat a window whose resetsAt is exactly now as over the ceiling', () => {
    const advice = advise({ current: 2 }, [{ kind: 'five_hour', percentUsed: 90, resetsAt: resetsIn(0) }])
    expect(advice.reason).not.toBe('ceiling')
  })

  test('It returns hold for a lone window that has reset', () => {
    const advice = advise({ current: 2 }, [{ kind: 'five_hour', percentUsed: 90, resetsAt: resetsIn(-MINUTE) }])
    expect(advice.reason).toBe('hold')
  })

  test('It returns workers 0 and reason ceiling_reset_unknown for a window over the ceiling with no resetsAt', () => {
    expect(advise({ current: 2 }, [{ kind: 'five_hour', percentUsed: 85 }])).toEqual({ workers: 0, reason: 'ceiling_reset_unknown' })
  })

  test('It returns ceiling_reset_unknown for an unparseable resetsAt over the ceiling', () => {
    expect(advise({ current: 2 }, [{ kind: 'five_hour', percentUsed: 85, resetsAt: 'soon' }]).reason).toBe('ceiling_reset_unknown')
  })

  test('It returns ceiling_reset_unknown when any window over the ceiling has no resetsAt', () => {
    const limits = [{ kind: 'five_hour', percentUsed: 85 }, { kind: 'seven_day', percentUsed: 90, resetsAt: resetsIn(HOUR) }]
    expect(advise({ current: 2 }, limits).reason).toBe('ceiling_reset_unknown')
  })

  test('It returns ceiling when an exhausted window resets while another is fine', () => {
    const limits = [fiveHour(90, 10), sevenDay(10, 50)]
    expect(advise({ current: 2 }, limits).reason).toBe('ceiling')
  })

  test('It checks the ceiling before the reading is judged stale', () => {
    expect(advise({ current: 2 }, [fiveHour(90, 10)], NOW - 10 * MINUTE).reason).toBe('ceiling')
  })

  test('It returns reason unknown for a reading whose last push was more than 5 minutes ago', () => {
    expect(advise({ current: 3, max: 4 }, [fiveHour(10, 50)], NOW - 6 * MINUTE)).toEqual({
      workers: 3,
      reason: 'unknown',
      measuredAt: new Date(NOW - 6 * MINUTE).toISOString(),
    })
  })

  test('It trusts a reading whose last push was exactly 5 minutes ago', () => {
    expect(advise({ current: 2 }, [fiveHour(10, 50)], NOW - 5 * MINUTE).reason).toBe('step_up')
  })

  test('It trusts a reading with no recorded push', () => {
    expect(advise({ current: 2 }, [fiveHour(10, 50)]).reason).toBe('step_up')
  })

  test('It reports measuredAt as an ISO time when a push is recorded', () => {
    expect(advise({ current: 2 }, [fiveHour(10, 50)], NOW - MINUTE).measuredAt).toBe(new Date(NOW - MINUTE).toISOString())
  })

  test('It never raises the count when the reading is unknown', () => {
    expect(advise({ current: 1, max: 4 }, [], undefined).workers).toBe(1)
  })
})

const argumentCases: Array<[string, unknown, ReturnType<typeof normalizeAdviceArgs>]> = [
  ['a fractional current', { current: 2.5 }, { current: 0, ceilingPercent: 80, min: 1, max: 4, step: 1 }],
  ['a negative ceiling', { current: 2, ceilingPercent: -1 }, { current: 2, ceilingPercent: 80, min: 1, max: 4, step: 1 }],
  ['a NaN min', { current: 2, min: Number.NaN }, { current: 2, ceilingPercent: 80, min: 1, max: 4, step: 1 }],
  ['an infinite max', { current: 2, max: Infinity }, { current: 2, ceilingPercent: 80, min: 1, max: 4, step: 1 }],
  ['a string step', { current: 2, step: '3' }, { current: 2, ceilingPercent: 80, min: 1, max: 4, step: 1 }],
  ['a min above max', { current: 2, min: 6, max: 3 }, { current: 2, ceilingPercent: 80, min: 3, max: 3, step: 1 }],
  ['a ceiling above 100', { current: 2, ceilingPercent: 150 }, { current: 2, ceilingPercent: 100, min: 1, max: 4, step: 1 }],
  ['a zero step', { current: 2, step: 0 }, { current: 2, ceilingPercent: 80, min: 1, max: 4, step: 0 }],
  ['no arguments at all', undefined, { current: 0, ceilingPercent: 80, min: 1, max: 4, step: 1 }],
]

for (const [name, args, expected] of argumentCases) {
  test(`It returns defaults from normalizeAdviceArgs for ${name}`, () => {
    expect(normalizeAdviceArgs(args)).toEqual(expected)
  })
}

test('It returns the count itself from clampWorkers inside the range', () => {
  expect(clampWorkers(2, 1, 4)).toBe(2)
})

test('It returns max from clampWorkers above the range', () => {
  expect(clampWorkers(9, 1, 4)).toBe(4)
})

test('It returns min from clampWorkers below the range', () => {
  expect(clampWorkers(0, 1, 4)).toBe(1)
})

const clampedRampCases: Array<[string, ThriftAdviseArgs, ReturnType<typeof fiveHour>, number]> = [
  ['step_down from a count above max', { current: 6, max: 4 }, fiveHour(70, 50), 4],
  ['step_down from a count far above max', { current: 9, max: 4, step: 2 }, fiveHour(70, 50), 4],
  ['step_up from a count below min', { current: 0, min: 3 }, fiveHour(10, 50), 3],
  ['step_up from a count far below min', { current: 0, min: 3, step: 1 }, fiveHour(10, 50), 3],
]

for (const [name, args, limit, workers] of clampedRampCases) {
  test(`It returns workers ${workers} within min and max for ${name}`, () => {
    expect(advise(args, [limit]).workers).toBe(workers)
  })
}

test('It returns the count from capWorkersAtMax when it is below max', () => {
  expect(capWorkersAtMax(0, 4)).toBe(0)
})

test('It returns max from capWorkersAtMax when the count is above it', () => {
  expect(capWorkersAtMax(9, 4)).toBe(4)
})

test('It returns pace equal to percentUsed when resetsAt is further off than the window length, so elapsed is held at 0', () => {
  const limits = [{ kind: 'five_hour', percentUsed: 10, resetsAt: resetsIn(10 * HOUR) }]
  expect(advise({ current: 2 }, limits).governing).toEqual({ kind: 'five_hour', percentUsed: 10, pace: 10 })
})

test('It keeps the governing window with the highest pace when it comes first', () => {
  const advice = advise({ current: 2 }, [sevenDay(70, 50), fiveHour(10, 50)])
  expect(advice.governing).toEqual({ kind: 'seven_day', percentUsed: 70, pace: 20 })
})

test('It keeps the paced governing window when a window with no pace comes after it', () => {
  const limits = [fiveHour(20, 50), { kind: 'spend_limit', percentUsed: 10, resetsAt: resetsIn(HOUR) }]
  expect(advise({ current: 2 }, limits).governing).toEqual({ kind: 'five_hour', percentUsed: 20, pace: -30 })
})

test('It reports measuredAt on a ceiling answer when a push is recorded', () => {
  expect(advise({ current: 2 }, [fiveHour(90, 10)], NOW - MINUTE)).toEqual({
    workers: 0,
    reason: 'ceiling',
    measuredAt: new Date(NOW - MINUTE).toISOString(),
  })
})

describe('unknownAdvice', () => {
  test('It returns reason unknown with the count when it is within max', () => {
    expect(unknownAdvice({ current: 3 })).toEqual({ workers: 3, reason: 'unknown' })
  })

  test('It returns max when the count is above it', () => {
    expect(unknownAdvice({ current: 9, max: 4 })).toEqual({ workers: 4, reason: 'unknown' })
  })

  test('It never raises a count below min', () => {
    expect(unknownAdvice({ current: 0, min: 3 })).toEqual({ workers: 0, reason: 'unknown' })
  })

  test('It returns workers 0 for arguments that are not an object', () => {
    expect(unknownAdvice(undefined)).toEqual({ workers: 0, reason: 'unknown' })
  })
})
