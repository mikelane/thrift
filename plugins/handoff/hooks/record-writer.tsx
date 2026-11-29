import type { EngineInterface } from 'claude-code'

import {
  adviseRecord,
  isUsableThriftHome,
  LOG_WRITER,
  logLocation,
  recordFromEvaluation,
  type AdviseRecord,
  type AdviseTriggerValues,
  type DecisionRecord,
  type Evaluation,
} from './decision-record'
import { debug } from './engine-log'
import type { SessionState } from './session-state'

type RecordBuilder = (now: number, sessionId: string) => DecisionRecord | AdviseRecord

async function appendRecord($: EngineInterface, sessionIdOverride: string | undefined, build: RecordBuilder): Promise<void> {
  try {
    const [now, id, thriftHome, home] = await Promise.all([
      $.clock.now(),
      sessionIdOverride ?? $.session.id(),
      $.env.get('THRIFT_HOME'),
      $.env.get('HOME'),
    ])
    const location = logLocation(thriftHome, home)
    const isThriftHomeIgnored = Boolean(thriftHome) && !isUsableThriftHome(thriftHome)
    if (isThriftHomeIgnored) {
      debug($, `THRIFT_HOME is not an absolute path, so ${location === null ? 'HOME is needed for a log location, and it is not set' : 'the default log location is used'}`)
    }
    if (location === null) return isThriftHomeIgnored ? undefined : debug($, 'no log location: neither THRIFT_HOME nor HOME is set')
    const ran = await $.process.run([...LOG_WRITER, location.dir, location.file], {
      stdin: `${JSON.stringify(build(now, id))}\n`,
    })
    if (ran.exitCode !== 0) debug($, `log write failed: ${ran.stderr.trim()}`)
  } catch (error) {
    debug($, `log write failed: ${String(error)}`)
  }
}

export async function writeRecord($: EngineInterface, state: SessionState, evaluation: Evaluation): Promise<void> {
  await appendRecord($, evaluation.sessionId, (now, id) => recordFromEvaluation(state, evaluation, now, id))
}

export async function writeAdviseRecord($: EngineInterface, engineVersion: string, triggerValues: AdviseTriggerValues): Promise<void> {
  await appendRecord($, undefined, (now, sessionId) => adviseRecord({ now, sessionId, engineVersion, triggerValues }))
}
