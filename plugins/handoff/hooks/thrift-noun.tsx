import type { EngineInterface, On } from 'claude-code'

import type { ThriftAdvice, ThriftAdviseArgs } from '../types'
import { adviseConcurrency, keepWorkers, normalizeAdviceArgs, type RateLimit } from './concurrency-advice'
import { adviseTriggerValues } from './decision-record'
import { debug } from './engine-log'
import { readVersion } from './lifecycle-hooks'
import { writeAdviseRecord } from './record-writer'
import type { SessionState } from './session-state'

// What the noun answers when no hook of handoff's is above it. `$` does not exist yet when engine.create builds the noun, so
// this cannot read the session: it answers as the advisor does for an empty reading, and never raises the count.
const unknownAdvice = (args: ThriftAdviseArgs | undefined): ThriftAdvice => {
  const { current, max } = normalizeAdviceArgs(args)
  return { workers: keepWorkers(current, max), reason: 'unknown' }
}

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
    return { ...built, thrift: { advise: async (args: ThriftAdviseArgs) => unknownAdvice(args) } }
  })

  on('thrift.advise', async ($, e) => {
    // The .catch below hands a throw to the engine.create default, which has no `$` and writes no record, so say why here.
    try {
      const [rateLimits, now] = await Promise.all([readRateLimits($), $.clock.now()])
      // A reading with no push seen yet (the plugin restarted, or none has come) counts as received now, so it goes stale
      // 5 minutes later if no push arrives. Later calls leave it alone.
      if (state.lastMeasureAt === undefined && rateLimits.length > 0) state.lastMeasureAt = now
      // Read for this record only. A failed session.start read held the mode at off as an untested engine, and storing a later
      // read would make the handoff records that follow show a tested version while the mode stays off.
      const engineVersion = state.engineVersion === 'unknown' ? (await readVersion($)).engineVersion : state.engineVersion
      const advice = adviseConcurrency({ args: e, rateLimits, now, sampledAt: state.lastMeasureAt })
      await writeAdviseRecord($, engineVersion, adviseTriggerValues(normalizeAdviceArgs(e).current, advice))
      return { value: advice }
    } catch (error) {
      debug($, `thrift.advise failed, so it answers the default (reason unknown) and writes no record: ${String(error)}`)
      throw error
    }
  }).catch(($, e, next) => next(e))

  // The time of the last push, kept for the advisor. It is not cleared at session.end: a /clear does not age the reading.
  on('session.measure', async ($, e, next) => {
    try {
      state.lastMeasureAt = await $.clock.now()
    } catch (error) {
      debug($, `could not time the session.measure push, so thrift.advise keeps the previous push time: ${String(error)}`)
    }
    return next(e)
  }).catch(($, e, next) => next(e))
}
