import { describe, expect, test } from 'claude-code/testing'
import type { Plugin } from 'claude-code/testing'

import { weakBand } from './band-turn-fixtures'
import { install, startSession, type World } from './helpers'
import { NEXT_TASK_CONSUMER, callNextTask } from './thrift-advise-fixtures'

const TASK = 'Work on item 42'

type Engine = Parameters<typeof startSession>[0]

// A consumer that sets the same text again while the plugin's own submit of that text is running.
const RESETTER: Plugin = {
  name: 'next-task-resetter',
  register(on) {
    on('prompt.submit', async ($, e, next) => {
      if (e.origin.kind === 'plugin' && e.text === TASK) await $.thrift.setNextTask({ text: TASK })
      return next(e)
    })
  },
}

const handOff = async ($: Engine, world: World) => {
  const band = await weakBand($, world)
  await band.press({ key: 'handoff' })
  await world.clock.settle()
}

describe('next task adversarial', () => {
  test('It keeps a task set to the same text while its submit ran', { plugins: [NEXT_TASK_CONSUMER, RESETTER], options: { handoffMode: 'ask', continueAfterHandoff: true } }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await callNextTask($, world, { call: 'setNextTask', text: TASK })
    await handOff($, world)
    expect(await callNextTask($, world, { call: 'clearNextTask' })).toEqual({ cleared: true })
  })
})
