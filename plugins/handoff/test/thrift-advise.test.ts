import { describe, expect, test } from 'claude-code/testing'
import type { Plugin } from 'claude-code/testing'

import { adviseRecord, adviseTriggerValues } from '../hooks/decision-record'
import type { ThriftAdvice, ThriftAdviseArgs } from '../types'
import { ACT } from './handoff-flow-fixtures'
import { agentIn, completeTurn, growTo200k, install, lastRecord, startSession, type World } from './helpers'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

// The kit refuses a call on `$.thrift` from a test file, since a test file is no hooks module that calls it. So a consumer
// plugin makes the call, as autopilot does: a task-notification prompt carries the arguments as JSON, and the answer goes to
// the debug log, where the world records it. A task-notification passes through handoff's prompt hook untouched.
const CONSUMER: Plugin = {
  name: 'consumer',
  register(on) {
    on('prompt.submit', async ($, e, next) => {
      const advice = await $.thrift.advise(JSON.parse(e.text))
      $.ui.log(`ADVISE ${JSON.stringify(advice)}`, { to: 'debug' })
      return next(e)
    })
  },
}

// A step beneath handoff that makes the clock fail, so handoff's thrift.advise hook throws and the engine.create default answers.
const BROKEN_CLOCK: Plugin = {
  name: 'broken-clock',
  tier: 'append',
  register(on) {
    on('clock.now', () => {
      throw new Error('clock failed')
    })
  },
}

// A step beneath handoff that refuses the clock. The kit skips a step that throws and its mock clock answers instead, so
// BROKEN_CLOCK never reaches handoff; a refusal does, and makes $.clock.now() reject.
const DENIED_CLOCK: Plugin = {
  name: 'denied-clock',
  tier: 'append',
  register(on) {
    on('clock.now', () => ({ deny: 'clock denied' }))
  },
}

const WITH_CONSUMER = { plugins: [CONSUMER] } as const

const advise = async ($: Parameters<typeof startSession>[0], world: World, args: ThriftAdviseArgs): Promise<ThriftAdvice> => {
  const before = world.debugLines.length
  await $.prompt.submit({ text: JSON.stringify(args), wait: false, origin: { kind: 'task-notification' } })
  const line = world.debugLines.slice(before).find(text => text.startsWith('ADVISE '))
  if (line === undefined) throw new Error('the consumer logged no advice')
  return JSON.parse(line.slice('ADVISE '.length))
}

const fiveHour = (world: World, percentUsed: number, elapsedPercent: number) => ({
  kind: 'five_hour',
  percentUsed,
  resetsAt: new Date(world.clock.now() + 5 * HOUR * (1 - elapsedPercent / 100)).toISOString(),
})

const measured = ($: Parameters<typeof startSession>[0]) =>
  $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['rateLimits'] })

describe('the engine.create default', () => {
  test('It answers reason unknown with the clamped count when the thrift.advise hook throws', { plugins: [CONSUMER, DENIED_CLOCK] }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await advise($, world, { current: 2 })).toEqual({ workers: 2, reason: 'unknown' })
  })

  test('It clamps current to max in the default answer', { plugins: [CONSUMER, DENIED_CLOCK] }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await advise($, world, { current: 9, max: 4 })).toEqual({ workers: 4, reason: 'unknown' })
  })

  test('It writes a debug line with the error when the thrift.advise hook throws', { plugins: [CONSUMER, DENIED_CLOCK] }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await advise($, world, { current: 2 })
    expect(world.debugLines).toContain('thrift.advise failed, so it answers the default (reason unknown) and writes no record: HooksError: handoff: $.clock.now: clock denied')
  })
})

describe('the session.measure hook', () => {
  test('It writes a debug line and passes the push on when the clock cannot be read', { plugins: [DENIED_CLOCK] }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    const result = await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['rateLimits'] })
    expect(result).toEqual({ changed: ['rateLimits'] })
    expect(world.debugLines).toContain('could not time the session.measure push, so thrift.advise keeps the previous push time: HooksError: handoff: $.clock.now: clock denied')
  })
})

describe('the thrift.advise hook', () => {
  test('It answers ramp_up from a reading under pace', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [fiveHour(world, 20, 50)]
    await startSession($)
    expect(await advise($, world, { current: 2 })).toMatchObject({ workers: 3, reason: 'ramp_up', governing: { kind: 'five_hour', pace: -30 } })
  })

  test('It answers step_down from a reading over pace', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [fiveHour(world, 60, 40)]
    await startSession($)
    expect(await advise($, world, { current: 2 })).toMatchObject({ workers: 1, reason: 'step_down' })
  })

  test('It answers hold from a reading on pace', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [fiveHour(world, 50, 50)]
    await startSession($)
    expect(await advise($, world, { current: 2 })).toMatchObject({ workers: 2, reason: 'hold' })
  })

  test('It answers workers 0 and reason ceiling for a seven_day window at the ceiling', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [{ kind: 'seven_day', percentUsed: 80, resetsAt: new Date(world.clock.now() + 24 * HOUR).toISOString() }]
    await startSession($)
    expect(await advise($, world, { current: 3 })).toMatchObject({ workers: 0, reason: 'ceiling' })
  })

  test('It answers reason unknown from an empty rateLimits and never raises the count', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await advise($, world, { current: 3, max: 4 })).toEqual({ workers: 3, reason: 'unknown' })
  })

  test('It answers reason unknown when the last session.measure push was 6 minutes ago', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await measured($)
    await world.clock.advance(6 * MINUTE)
    world.rateLimits = [fiveHour(world, 20, 50)]
    expect(await advise($, world, { current: 3, max: 4 })).toMatchObject({ workers: 3, reason: 'unknown' })
  })

  test('It trusts a reading whose last session.measure push was a minute ago', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await measured($)
    await world.clock.advance(MINUTE)
    world.rateLimits = [fiveHour(world, 20, 50)]
    expect(await advise($, world, { current: 2 })).toMatchObject({ reason: 'ramp_up' })
  })

  test('It reports sampledAt as the time of the last push', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await measured($)
    const pushedAt = new Date(world.clock.now()).toISOString()
    await world.clock.advance(MINUTE)
    world.rateLimits = [fiveHour(world, 20, 50)]
    expect((await advise($, world, { current: 2 })).sampledAt).toBe(pushedAt)
  })

  test('It keeps the push time across a /clear', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await measured($)
    await world.clock.advance(6 * MINUTE)
    await $.session.end({ reason: 'clear', sessionId: 'old-session', resume: { id: 'old-session' } })
    world.rateLimits = [fiveHour(world, 20, 50)]
    expect(await advise($, world, { current: 2 })).toMatchObject({ reason: 'unknown' })
  })

  test('It answers reason unknown when session usage cannot be read', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.usageDenied = true
    await startSession($)
    expect(await advise($, world, { current: 2 })).toEqual({ workers: 2, reason: 'unknown' })
    expect(world.debugLines).toContain('could not read rate limits for thrift.advise, so it answers as for an empty reading: HooksError: handoff: $.session.usage: no usage')
    expect(lastRecord(world)).toMatchObject({ action: 'advise', trigger_values: { current: 2, workers: 2, reason: 'unknown' } })
  })

  test('It answers whatever handoffMode is set to', { ...WITH_CONSUMER, options: { handoffMode: 'off' } }, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [fiveHour(world, 20, 50)]
    await startSession($)
    expect(await advise($, world, { current: 2 })).toMatchObject({ reason: 'ramp_up' })
  })
})

describe('the first reading with no push', () => {
  test('It sets sampledAt to now on the first call with a non-empty reading and no push', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [fiveHour(world, 20, 50)]
    await startSession($)
    const calledAt = new Date(world.clock.now()).toISOString()
    expect((await advise($, world, { current: 2 })).sampledAt).toBe(calledAt)
  })

  test('It answers reason unknown a call more than 5 minutes later with no push in between', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [fiveHour(world, 20, 50)]
    await startSession($)
    await advise($, world, { current: 2 })
    await world.clock.advance(6 * MINUTE)
    world.rateLimits = [fiveHour(world, 20, 50)]
    expect(await advise($, world, { current: 2 })).toMatchObject({ workers: 2, reason: 'unknown' })
  })

  test('It does not advance sampledAt on a later call', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [fiveHour(world, 20, 50)]
    await startSession($)
    const first = await advise($, world, { current: 2 })
    await world.clock.advance(MINUTE)
    world.rateLimits = [fiveHour(world, 20, 50)]
    expect((await advise($, world, { current: 2 })).sampledAt).toBe(first.sampledAt)
  })

  test('It leaves sampledAt unset after a call with an empty reading', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect((await advise($, world, { current: 2 })).sampledAt).toBeUndefined()
  })

  test('It starts the clock on the first non-empty reading after an empty one', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await advise($, world, { current: 2 })
    await world.clock.advance(10 * MINUTE)
    world.rateLimits = [fiveHour(world, 20, 50)]
    const calledAt = new Date(world.clock.now()).toISOString()
    expect(await advise($, world, { current: 2 })).toMatchObject({ reason: 'ramp_up', sampledAt: calledAt })
  })
})

describe('the advise decision record', () => {
  test('It writes one record with component handoff, mode active and action advise', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [fiveHour(world, 20, 50)]
    await startSession($)
    const before = world.records.length
    await advise($, world, { current: 2 })
    expect(world.records.length).toBe(before + 1)
    expect(lastRecord(world)).toMatchObject({ component: 'handoff', mode: 'active', action: 'advise' })
  })

  test('It records current, workers, reason and the governing window', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [fiveHour(world, 20, 50)]
    await startSession($)
    await advise($, world, { current: 2 })
    expect(lastRecord(world).trigger_values).toEqual({
      current: 2,
      workers: 3,
      reason: 'ramp_up',
      governing_kind: 'five_hour',
      governing_pace: -30,
    })
  })

  test('It leaves the governing fields out when no window has a pace', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await advise($, world, { current: 2 })
    expect(lastRecord(world).trigger_values).toEqual({ current: 2, workers: 2, reason: 'unknown' })
  })

  test('It holds only numbers and strings in trigger_values', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.rateLimits = [fiveHour(world, 20, 50)]
    await startSession($)
    await advise($, world, { current: 2 })
    const kinds = Object.values(lastRecord(world).trigger_values).map(value => typeof value)
    expect(kinds.filter(kind => kind !== 'number' && kind !== 'string')).toEqual([])
  })

  test('It writes the record with the engine version of the session', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await advise($, world, { current: 2 })
    expect(lastRecord(world).engine_version).toBe('2.1.295')
  })
})

describe('the engine version of an advise record', () => {
  test('It leaves a later handoff record at unknown after a failed session.start read and a successful advise read', WITH_CONSUMER, async ($, on) => {
    const world = install($, on)
    world.versionThrows = true
    await startSession($)
    world.versionThrows = false
    await advise($, world, { current: 2 })
    expect(lastRecord(world).engine_version).toBe('2.1.295')
    await completeTurn($)
    expect(lastRecord(world).engine_version).toBe('unknown')
  })
})

describe('the fan-out contract', () => {
  const unfinishedSubagents = ['pending', 'running', 'waiting'] as const

  for (const status of unfinishedSubagents) {
    test(`It compacts and does not clear in act mode with a ${status} subagent`, ACT, async ($, on) => {
      const world = install($, on)
      world.agents = [agentIn(status)]
      await startSession($)
      await growTo200k($, world)
      await completeTurn($)
      await world.clock.settle()
      expect(world.effects).toContain('compact')
      expect(world.effects).not.toContain('clear')
    })
  }
})

describe('adviseTriggerValues', () => {
  test('It returns current, workers, reason and the governing kind and pace when a window governs', () => {
    const advice: ThriftAdvice = { workers: 3, reason: 'ramp_up', governing: { kind: 'five_hour', percentUsed: 20, pace: -30 } }
    expect(adviseTriggerValues(2, advice)).toEqual({ current: 2, workers: 3, reason: 'ramp_up', governing_kind: 'five_hour', governing_pace: -30 })
  })

  test('It returns only current, workers and reason when no window governs', () => {
    expect(adviseTriggerValues(2, { workers: 2, reason: 'hold' })).toEqual({ current: 2, workers: 2, reason: 'hold' })
  })
})

describe('adviseRecord', () => {
  test('It returns an active advise record of component handoff with the ISO time, session id and engine version', () => {
    const triggerValues = { current: 2, workers: 2, reason: 'hold' as const }
    expect(adviseRecord({ now: Date.UTC(2026, 10, 1, 12), sessionId: 'session-1', engineVersion: '2.1.295', triggerValues })).toEqual({
      ts: '2026-11-01T12:00:00.000Z',
      session_id: 'session-1',
      component: 'handoff',
      mode: 'active',
      action: 'advise',
      engine_version: '2.1.295',
      trigger_values: triggerValues,
    })
  })
})

describe('registerThriftNoun', () => {
  test('It returns the result of the session.measure step beneath it', WITH_CONSUMER, async ($, on) => {
    install($, on)
    await startSession($)
    expect(await measured($)).toEqual({ changed: ['rateLimits'] })
  })

  test('It returns the result of the session.measure step beneath it when the clock cannot be read', { plugins: [CONSUMER, BROKEN_CLOCK] }, async ($, on) => {
    install($, on)
    await startSession($)
    expect(await measured($)).toEqual({ changed: ['rateLimits'] })
  })
})
