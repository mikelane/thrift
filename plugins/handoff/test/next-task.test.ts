import { describe, expect, test } from 'claude-code/testing'

import { CONTINUE_PROMPT } from '../hooks/continue-decision'
import { bandAfterFinishedTask, weakBand } from './band-turn-fixtures'
import { answered, holdFork, install, lastRecord, runCommand, startSession, type World } from './helpers'
import { NEXT_TASK_CONSUMER, callNextTask } from './thrift-advise-fixtures'

const CONTINUING = { plugins: [NEXT_TASK_CONSUMER], options: { handoffMode: 'ask', continueAfterHandoff: true } } as const
const TASK = 'Work on item 42'
const MARKER = 'SECRET-MARKER'

type Engine = Parameters<typeof startSession>[0]

const setTask = ($: Engine, world: World, text: string) => callNextTask($, world, { call: 'setNextTask', text })
const pluginEntries = (world: World) => world.effects.filter(effect => effect.startsWith('entered:plugin'))
const taskEntry = (text: string) => `entered:plugin:${text}`

const handOffFromWeakBand = async ($: Engine, world: World) => {
  const band = await weakBand($, world)
  await band.press({ key: 'handoff' })
  await world.clock.settle()
}

describe('thrift.setNextTask', () => {
  test('It answers accepted true and replaced false for the first task', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await setTask($, world, TASK)).toEqual({ accepted: true, replaced: false })
  })

  test('It answers accepted true and replaced true for a second task', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, 'A')
    expect(await setTask($, world, 'B')).toEqual({ accepted: true, replaced: true })
  })

  test('It answers accepted false for the empty text', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await setTask($, world, '')).toEqual({ accepted: false, replaced: false })
  })

  test('It answers accepted false for whitespace-only text', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await setTask($, world, '   ')).toEqual({ accepted: false, replaced: false })
  })

  test('It keeps the pending task when blank text is refused', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, TASK)
    expect(await setTask($, world, '  ')).toEqual({ accepted: false, replaced: false })
    await handOffFromWeakBand($, world)
    expect(pluginEntries(world)).toContain(taskEntry(TASK))
  })
})

describe('thrift.clearNextTask', () => {
  test('It answers cleared true and the next continue submits the continue prompt', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, TASK)
    expect(await callNextTask($, world, { call: 'clearNextTask' })).toEqual({ cleared: true })
    await handOffFromWeakBand($, world)
    expect(pluginEntries(world)).toEqual([taskEntry(CONTINUE_PROMPT)])
  })

  test('It answers cleared false when no task is pending', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    expect(await callNextTask($, world, { call: 'clearNextTask' })).toEqual({ cleared: false })
  })
})

describe('a pending task at the continue', () => {
  test('It submits the task with the plugin origin in place of the continue prompt', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, TASK)
    await handOffFromWeakBand($, world)
    expect(pluginEntries(world)).toEqual([taskEntry(TASK)])
  })

  test('It writes next_task submitted on the cleared record', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, TASK)
    await handOffFromWeakBand($, world)
    expect(lastRecord(world)).toMatchObject({ action: 'cleared', trigger_values: { continued: 'submitted', next_task: 'submitted' } })
  })

  test('It submits the replacing task after a second setNextTask', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, 'A')
    await setTask($, world, 'B')
    await handOffFromWeakBand($, world)
    expect(pluginEntries(world)).toEqual([taskEntry('B')])
  })

  test('It clears the task once submitted, so the next handoff submits the continue prompt', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, TASK)
    await handOffFromWeakBand($, world)
    await handOffFromWeakBand($, world)
    expect(pluginEntries(world)).toEqual([taskEntry(TASK), taskEntry(CONTINUE_PROMPT)])
  })

  test('It survives the handoff clear and is submitted into the fresh session', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, TASK)
    await handOffFromWeakBand($, world)
    expect(world.effects.filter(effect => effect === 'clear' || effect === taskEntry(TASK))).toEqual(['clear', taskEntry(TASK)])
  })

  test('It keeps the task pending and writes next_task pending when the person cleared first', CONTINUING, async ($, on) => {
    const world = install($, on)
    const fork = holdFork(world)
    await startSession($)
    await setTask($, world, TASK)
    const band = await weakBand($, world)
    await band.press({ key: 'handoff' })
    await world.clock.settle()
    await runCommand($, 'clear')
    await world.clock.settle()
    fork.release(answered('The handoff note.'))
    await world.clock.settle()
    expect(pluginEntries(world)).toEqual([])
    expect(lastRecord(world).trigger_values).toMatchObject({ continue_skip: 'cleared_by_person', next_task: 'pending' })
  })

  test('It submits the kept task at the next handoff', CONTINUING, async ($, on) => {
    const world = install($, on)
    const fork = holdFork(world)
    await startSession($)
    await setTask($, world, TASK)
    const band = await weakBand($, world)
    await band.press({ key: 'handoff' })
    await world.clock.settle()
    await runCommand($, 'clear')
    await world.clock.settle()
    fork.release(answered('The handoff note.'))
    await world.clock.settle()
    world.fork = async () => answered('The second note.')
    await runCommand($, 'handoff')
    await world.clock.settle()
    expect(pluginEntries(world)).toEqual([taskEntry(TASK)])
  })

  test('It keeps the task pending and writes next_task pending after a strong signal', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, TASK)
    const band = await bandAfterFinishedTask($, world)
    await band.press({ key: 'handoff' })
    await world.clock.settle()
    expect(pluginEntries(world)).toEqual([])
    expect(lastRecord(world).trigger_values).toMatchObject({ continue_skip: 'strong_signal', next_task: 'pending' })
  })

  test('It keeps the task pending and writes next_task pending when the submit fails', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, TASK)
    world.submitThrows = true
    await handOffFromWeakBand($, world)
    expect(lastRecord(world).trigger_values).toMatchObject({ continue_skip: 'submit_failed', next_task: 'pending' })
    world.submitThrows = false
    await handOffFromWeakBand($, world)
    expect(pluginEntries(world)).toEqual([taskEntry(TASK)])
  })

  test('It writes no next_task field when no task is pending', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await handOffFromWeakBand($, world)
    expect(lastRecord(world).trigger_values).not.toHaveProperty('next_task')
  })

  test('It writes next_task pending when continueAfterHandoff is off', { plugins: [NEXT_TASK_CONSUMER], options: { handoffMode: 'ask' } }, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, TASK)
    await handOffFromWeakBand($, world)
    expect(lastRecord(world).trigger_values).toMatchObject({ continued: 'off', next_task: 'pending' })
  })
})

describe('the task text and the logs', () => {
  test('It writes the task text to no decision record and no debug line', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, MARKER)
    await handOffFromWeakBand($, world)
    expect(JSON.stringify(world.records)).not.toContain(MARKER)
    expect(world.debugLines.filter(line => line.includes(MARKER))).toEqual([])
  })

  test('It writes the task text to no debug line when the submit fails', CONTINUING, async ($, on) => {
    const world = install($, on)
    await startSession($)
    await setTask($, world, MARKER)
    world.submitThrows = true
    await handOffFromWeakBand($, world)
    expect(JSON.stringify(world.records)).not.toContain(MARKER)
    expect(world.debugLines.filter(line => line.includes(MARKER))).toEqual([])
  })
})
