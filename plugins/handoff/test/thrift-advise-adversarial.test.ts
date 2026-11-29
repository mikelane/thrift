import { describe, expect, test } from 'claude-code/testing'
import type { Plugin } from 'claude-code/testing'

import type { ThriftAdvice, ThriftAdviseArgs } from '../types'
import { install, lastRecord, startSession, type World } from './helpers'

// Cases where $.thrift.advise disagrees with its README or with the decision-log contract. Each test fails on db7ecd8.

// The same consumer as thrift-advise.test.ts: a task-notification prompt carries the arguments, the answer goes to the debug log.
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

const advise = async ($: Parameters<typeof startSession>[0], world: World, args: ThriftAdviseArgs): Promise<ThriftAdvice> => {
  const before = world.debugLines.length
  await $.prompt.submit({ text: JSON.stringify(args), wait: false, origin: { kind: 'task-notification' } })
  const line = world.debugLines.slice(before).find(text => text.startsWith('ADVISE '))
  if (line === undefined) throw new Error('the consumer logged no advice')
  return JSON.parse(line.slice('ADVISE '.length))
}

describe('an unknown reading never raises the count (README, API for other plugins)', () => {
  // A coordinator's first call is current 0. The README says "Unknown never raises the count"; the answer is clamp(0, 1, 4) = 1.
  test('It answers workers 0 for current 0 on an empty reading', { plugins: [CONSUMER] }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await advise($, world, { current: 0 })).toEqual({ workers: 0, reason: 'unknown' })
  })

  // The README says of the default: "so a failure never raises the count".
  test('It answers workers 0 for current 0 from the engine.create default', { plugins: [CONSUMER, BROKEN_CLOCK] }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await advise($, world, { current: 0 })).toEqual({ workers: 0, reason: 'unknown' })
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

  // The README's log table says trigger_values.effective_mode is "Present on every record".
  test('It carries trigger_values.effective_mode on the advise record', { plugins: [CONSUMER] }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await advise($, world, { current: 2 })
    expect(lastRecord(world).trigger_values).toHaveProperty('effective_mode')
  })
})
