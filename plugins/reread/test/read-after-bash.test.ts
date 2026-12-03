import { describe, expect, test } from 'claude-code/testing'

import { install } from './world'
import { isStub, lastRecord, read, runTool, triggerValues } from './world-actions'
import { putFile, rewriteKeepingStat, SEVEN_LINES } from './world-files'

const ACT = { options: { readMode: 'act' } }

const SAME_SIZE_OTHER_BYTES = SEVEN_LINES.replace('one', 'uno')
const LONGER = `${SEVEN_LINES}\neight`

const decisionOf = (record: ReturnType<typeof lastRecord>) => [record.trigger_values.decision, record.trigger_values.reason]

describe('a Read after a Bash call that leaves the file alone', () => {
  test('It answers the repeat with a stub recorded as dedupe, exact_repeat', ACT, async ($, on) => {
    const world = install($, on)
    putFile(world, '/work/a.ts', SEVEN_LINES)
    await read($, '/work/a.ts')
    await runTool($, 'Bash', { command: 'git status' })
    const second = await read($, '/work/a.ts')
    expect([isStub(second), decisionOf(lastRecord(world))]).toEqual([true, ['dedupe', 'exact_repeat']])
  })

  test('It still answers a subagent’s repeat with a stub after a Bash call in the main loop', ACT, async ($, on) => {
    const world = install($, on)
    putFile(world, '/work/a.ts', SEVEN_LINES)
    await read($, '/work/a.ts', { agentId: 'agent-1' })
    await runTool($, 'Bash', { command: 'ls' })
    const again = await read($, '/work/a.ts', { agentId: 'agent-1' })
    expect(isStub(again)).toBe(true)
  })
})

describe('a Read after a Bash call that changes the file', () => {
  test('It passes the read through as changed when the size differs', ACT, async ($, on) => {
    const world = install($, on)
    putFile(world, '/work/a.ts', SEVEN_LINES)
    await read($, '/work/a.ts')
    await runTool($, 'Bash', { command: 'echo eight >> a.ts' })
    putFile(world, '/work/a.ts', LONGER)
    const second = await read($, '/work/a.ts')
    expect([isStub(second), decisionOf(lastRecord(world))]).toEqual([false, ['pass', 'changed']])
  })

  test('It passes the read through as changed when the bytes differ at the same size with a new mtime', ACT, async ($, on) => {
    const world = install($, on)
    putFile(world, '/work/a.ts', SEVEN_LINES)
    await read($, '/work/a.ts')
    await runTool($, 'Bash', { command: 'sed -i s/one/uno/ a.ts' })
    putFile(world, '/work/a.ts', SAME_SIZE_OTHER_BYTES)
    const second = await read($, '/work/a.ts')
    expect([isStub(second), decisionOf(lastRecord(world))]).toEqual([false, ['pass', 'changed']])
  })

  test('It passes the read through as changed, by the hash, when size and mtime are unchanged', ACT, async ($, on) => {
    const world = install($, on)
    putFile(world, '/work/a.ts', SEVEN_LINES)
    await read($, '/work/a.ts')
    await runTool($, 'Bash', { command: 'sed -i s/one/uno/ a.ts' })
    rewriteKeepingStat(world, '/work/a.ts', SAME_SIZE_OTHER_BYTES)
    const second = await read($, '/work/a.ts')
    expect([isStub(second), decisionOf(lastRecord(world))]).toEqual([false, ['pass', 'changed']])
  })

  test('It passes the next read through as changed when the Bash call ran in parallel with a read', ACT, async ($, on) => {
    const world = install($, on)
    putFile(world, '/work/a.ts', SEVEN_LINES)
    await Promise.all([read($, '/work/a.ts'), runTool($, 'Bash', { command: 'sed -i s/one/uno/ a.ts' })])
    putFile(world, '/work/a.ts', SAME_SIZE_OTHER_BYTES)
    const next = await read($, '/work/a.ts')
    expect([isStub(next), decisionOf(lastRecord(world))]).toEqual([false, ['pass', 'changed']])
  })
})

describe('noteToolRan after Bash', () => {
  test('It drops no reads in any loop', ACT, async ($, on) => {
    const world = install($, on)
    putFile(world, '/work/a.ts', SEVEN_LINES)
    await read($, '/work/a.ts')
    await read($, '/work/a.ts', { agentId: 'agent-1' })
    await runTool($, 'Bash', { command: 'ls' })
    const [main, agent] = [await read($, '/work/a.ts'), await read($, '/work/a.ts', { agentId: 'agent-1' })]
    expect([isStub(main), isStub(agent)]).toEqual([true, true])
  })

  test('It writes no invalidate record while reads are tracked', ACT, async ($, on) => {
    const world = install($, on)
    putFile(world, '/work/a.ts', SEVEN_LINES)
    await read($, '/work/a.ts')
    const before = world.records.length
    await runTool($, 'Bash', { command: 'ls' })
    expect([world.records.length, triggerValues(world).reason]).toEqual([before, 'first_read'])
  })
})
