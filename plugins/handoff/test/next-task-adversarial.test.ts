import { describe, expect, test } from 'claude-code/testing'

import { weakBand } from './band-turn-fixtures'
import { install, startSession, type World } from './helpers'
import { NEXT_TASK_CONSUMER, callNextTask } from './thrift-advise-fixtures'

const TASK = 'Work on item 42'

type Engine = Parameters<typeof startSession>[0]

const handOff = async ($: Engine, world: World) => {
  const band = await weakBand($, world)
  await band.press({ key: 'handoff' })
  await world.clock.settle()
}

describe('a task set again while its own submit runs', () => {
  test('It keeps a task set to the same text while its submit ran', { plugins: [NEXT_TASK_CONSUMER], options: { handoffMode: 'ask', continueAfterHandoff: true } }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await callNextTask($, world, { call: 'setNextTask', text: TASK })
    // The consumer sets the same text again while the plugin's own submit of it is in flight.
    world.onSubmitting = async () => {
      world.onSubmitting = undefined
      expect(await callNextTask($, world, { call: 'setNextTask', text: TASK })).toEqual({ accepted: true, replaced: true })
    }
    await handOff($, world)
    expect(await callNextTask($, world, { call: 'clearNextTask' })).toEqual({ cleared: true })
  })
})
