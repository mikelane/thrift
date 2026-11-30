import type { EngineInterface, On } from 'claude-code'

import type { ThriftAdviseArgs, ThriftSetNextTaskArgs } from '../types'
import { adviseConcurrency, normalizeAdviceArgs, unknownAdvice, type RateLimit } from './concurrency-advice'
import { adviseTriggerValues } from './decision-record'
import { debug } from './engine-log'
import { readVersion } from './lifecycle-hooks'
import { clearNextTask, setNextTask } from './next-task'
import { writeAdviseRecord } from './record-writer'
import type { SessionState } from './session-state'

async function readRateLimits($: EngineInterface): Promise<RateLimit[]> {
  try {
    return (await $.session.usage()).rateLimits
  } catch (error) {
    debug($, `could not read rate limits for thrift.advise, so it answers as for an empty reading: ${String(error)}`)
    return []
  }
}

// A function declaration, not a const arrow: its hooks take `$`, and the engine follows `$` past an import only into a function.
export function registerThriftNoun(on: On, state: SessionState): void {
  // Not wrapped in .catch: a step that throws unloads the plugin, and this one only spreads the built `$` and adds a noun.
  on('engine.create', async (_$, e, next) => {
    const built = await next(e)
    return {
      ...built,
      thrift: {
        advise: async (args: ThriftAdviseArgs) => unknownAdvice(args),
        setNextTask: async (_args: ThriftSetNextTaskArgs) => ({ accepted: false, replaced: false }),
        clearNextTask: async () => ({ cleared: false }),
      },
    }
  })

  on('thrift.advise', async ($, e) => {
    // The .catch below hands a throw to the engine.create default, which has no `$` and writes no record, so say why here.
    try {
      const [rateLimits, now] = await Promise.all([readRateLimits($), $.clock.now()])
      // A reading with no push seen yet (the plugin restarted, or none has come) counts as received now, so it goes stale
      // 5 minutes later if no push arrives. Later calls leave it alone.
      if (state.lastMeasuredAt === undefined && rateLimits.length > 0) state.lastMeasuredAt = now
      // Read for this record only. A failed session.start read held the mode at off as an untested engine, and storing a later
      // read would make the handoff records that follow show a tested version while the mode stays off.
      const engineVersion = state.engineVersion === 'unknown' ? (await readVersion($)).engineVersion : state.engineVersion
      const advice = adviseConcurrency({ args: e, rateLimits, now, measuredAt: state.lastMeasuredAt })
      await writeAdviseRecord($, engineVersion, adviseTriggerValues(normalizeAdviceArgs(e).current, advice))
      return { value: advice }
    } catch (error) {
      debug($, `thrift.advise failed, so it answers the default (reason unknown) and writes no record: ${String(error)}`)
      throw error
    }
  }).catch(($, e, next) => next(e))

  // The task text is stored in session state only: no debug line or record below carries it.
  on('thrift.setNextTask', async (_$, e) => ({ value: setNextTask(state, (e as Partial<ThriftSetNextTaskArgs> | undefined)?.text) })).catch(($, e, next) => next(e))

  on('thrift.clearNextTask', async () => ({ value: clearNextTask(state) })).catch(($, e, next) => next(e))

  // The time of the last push, kept for the advisor. It is not cleared at session.end: a /clear does not age the reading.
  on('session.measure', async ($, e, next) => {
    try {
      state.lastMeasuredAt = await $.clock.now()
    } catch (error) {
      debug($, `could not time the session.measure push, so thrift.advise keeps the previous push time: ${String(error)}`)
    }
    return next(e)
  }).catch(($, e, next) => next(e))
}
