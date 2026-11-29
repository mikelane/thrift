import type { Plugin } from 'claude-code/testing'

import type { ThriftAdvice, ThriftAdviseArgs } from '../types'
import type { startSession, World } from './helpers'

// The kit refuses a call on `$.thrift` from a test file, since a test file is no hooks module that calls it. So a consumer
// plugin makes the call, as autopilot does: a task-notification prompt carries the arguments as JSON, and the answer goes to
// the debug log, where the world records it. A task-notification passes through handoff's prompt hook untouched.
export const CONSUMER: Plugin = {
  name: 'consumer',
  register(on) {
    on('prompt.submit', async ($, e, next) => {
      const advice = await $.thrift.advise(JSON.parse(e.text))
      $.ui.log(`ADVISE ${JSON.stringify(advice)}`, { to: 'debug' })
      return next(e)
    })
  },
}

// A step beneath handoff that refuses the clock, which makes $.clock.now() reject in handoff's hooks. A step that throws would
// not do: the kit skips it and its own mock clock answers instead.
export const DENIED_CLOCK: Plugin = {
  name: 'denied-clock',
  tier: 'append',
  register(on) {
    on('clock.now', () => ({ deny: 'clock denied' }))
  },
}

export const advise = async ($: Parameters<typeof startSession>[0], world: World, args: ThriftAdviseArgs): Promise<ThriftAdvice> => {
  const before = world.debugLines.length
  await $.prompt.submit({ text: JSON.stringify(args), wait: false, origin: { kind: 'task-notification' } })
  const line = world.debugLines.slice(before).find(text => text.startsWith('ADVISE '))
  if (line === undefined) throw new Error('the consumer logged no advice')
  return JSON.parse(line.slice('ADVISE '.length))
}
