import { describe, expect, test } from 'claude-code/testing'

import { install, lastRecord, startSession } from './helpers'
import { CONSUMER, DENIED_CLOCK, advise } from './thrift-advise-fixtures'

// Cases where $.thrift.advise disagrees with its README or with the decision-log contract. Each test fails on db7ecd8.

describe('an unknown reading never raises the count (README, API for other plugins)', () => {
  // A coordinator's first call is current 0. Unknown never raises the count, so 0 stays 0 (it is not clamped up to min).
  test('It answers workers 0 for current 0 on an empty reading', { plugins: [CONSUMER] }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await advise($, world, { current: 0 })).toEqual({ workers: 0, reason: 'unknown' })
  })

  // The README says of the default: "so a failure never raises the count".
  test('It answers workers 0 for current 0 from the engine.create default', { plugins: [CONSUMER, DENIED_CLOCK] }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await advise($, world, { current: 0 })).toEqual({ workers: 0, reason: 'unknown' })
    expect(world.debugLines).toContain('thrift.advise failed, so it answers the default (reason unknown) and writes no record: HooksError: handoff: $.clock.now: clock denied')
  })
})

describe('the advise decision record contract', () => {
  // Before handoff's session.start (a consumer's own session.start, or right after a /config restart) the record says
  // engine_version "unknown", though the hook holds a live $ that can read $.session.version().
  test('It writes the engine version of the session when advise runs before session.start', { plugins: [CONSUMER] }, async ($, on) => {
    const world = install($, on)
    await advise($, world, { current: 2 })
    expect(lastRecord(world).engine_version).toBe('2.1.295')
  })

  test('It leaves engine_version unknown and says why when the engine version cannot be read', { plugins: [CONSUMER] }, async ($, on) => {
    const world = install($, on)
    world.versionThrows = true
    await advise($, world, { current: 2 })
    expect(lastRecord(world).engine_version).toBe('unknown')
    expect(world.debugLines).toContain('could not read the engine version: HooksError: no implementation for session.version')
  })

  // The advise record is its own action with its own fields, so the handoff evaluation fields (effective_mode and the rest) are not on it.
  test('It writes only the documented advise fields on the advise record', { plugins: [CONSUMER] }, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [{ kind: 'five_hour', percentUsed: 20, resetsAt: new Date(world.clock.now() + 2.5 * 60 * 60 * 1000).toISOString() }]
    await startSession($)
    await advise($, world, { current: 2 })
    expect(Object.keys(lastRecord(world).trigger_values).sort()).toEqual(['current', 'governing_kind', 'governing_pace', 'reason', 'workers'])
  })

  test('It writes only current, workers and reason on an advise record with no governing window', { plugins: [CONSUMER] }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await advise($, world, { current: 2 })
    expect(Object.keys(lastRecord(world).trigger_values).sort()).toEqual(['current', 'reason', 'workers'])
  })
})
