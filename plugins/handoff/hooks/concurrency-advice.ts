import type { SessionRateLimit } from 'claude-code'

import type { ThriftAdvice, ThriftAdviseArgs, ThriftGoverningWindow } from '../types'

// The engine's declaration is the only source for this shape; the advisor reads just these fields of it.
export type RateLimit = Pick<SessionRateLimit, 'kind' | 'percentUsed' | 'resetsAt'>

type Settled = { current: number; ceilingPercent: number; min: number; max: number; step: number }

const DEFAULT_CEILING_PERCENT = 80
const DEFAULT_MIN = 1
const DEFAULT_MAX = 4
const DEFAULT_STEP = 1
const MAX_CEILING_PERCENT = 100
const STALE_AFTER_MS = 5 * 60 * 1000

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000
const PACE_TOLERANCE = 1e-9

const windowLengthMs = (kind: string): number | undefined => {
  if (kind === 'five_hour') return FIVE_HOURS_MS
  if (kind === 'seven_day') return SEVEN_DAYS_MS
  return undefined
}

const parseResetsAt = (resetsAt: string | undefined): number | undefined => {
  if (resetsAt === undefined) return undefined
  const time = Date.parse(resetsAt)
  return Number.isNaN(time) ? undefined : time
}

// Only windows that have not reset reach this (resetsAt is after now), so the elapsed time never passes the window.
const elapsedFraction = (resetsAt: number, now: number, windowMs: number): number => {
  const elapsed = windowMs - (resetsAt - now)
  return Math.max(0, elapsed / windowMs)
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0

const countOr = (value: unknown, fallback: number): number => (isCount(value) ? value : fallback)

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null

// Takes unknown: another plugin's call reaches the hook as whatever it passed, so every field is checked here.
export const normalizeAdviceArgs = (args: unknown): Settled => {
  const given = isRecord(args) ? args : {}
  const max = countOr(given.max, DEFAULT_MAX)
  return {
    current: countOr(given.current, 0),
    // An exceeded spend_limit can read past 100, so a ceiling above 100 would never stop on it.
    ceilingPercent: Math.min(countOr(given.ceilingPercent, DEFAULT_CEILING_PERCENT), MAX_CEILING_PERCENT),
    min: Math.min(countOr(given.min, DEFAULT_MIN), max),
    max,
    step: countOr(given.step, DEFAULT_STEP),
  }
}

// Unknown never raises the count: a count below min stays where it is, and only max lowers it.
export const capWorkersAtMax = (current: number, max: number): number => Math.min(current, max)

// What the engine.create default answers, with no `$` to read the session: the advisor's answer for an empty reading.
export const unknownAdvice = (args: unknown): ThriftAdvice => {
  const { current, max } = normalizeAdviceArgs(args)
  return { workers: capWorkersAtMax(current, max), reason: 'unknown' }
}

export const clampWorkers = (count: number, min: number, max: number): number => Math.max(min, Math.min(max, count))

type Reading = { limit: RateLimit; resetsAt: number | undefined }

const liveReadings = (rateLimits: readonly RateLimit[], now: number): Reading[] =>
  rateLimits
    .map(limit => ({ limit, resetsAt: parseResetsAt(limit.resetsAt) }))
    .filter(({ resetsAt }) => resetsAt === undefined || resetsAt > now)

const paceOf = ({ limit, resetsAt }: Reading, now: number): ThriftGoverningWindow | undefined => {
  const windowMs = windowLengthMs(limit.kind)
  if (windowMs === undefined || resetsAt === undefined) return undefined
  const elapsedPercent = elapsedFraction(resetsAt, now, windowMs) * 100
  return { kind: limit.kind, percentUsed: limit.percentUsed, pace: limit.percentUsed - elapsedPercent }
}

const governingOf = (readings: readonly Reading[], now: number): ThriftGoverningWindow | undefined =>
  readings.reduce<ThriftGoverningWindow | undefined>((governing, reading) => {
    const pace = paceOf(reading, now)
    return pace !== undefined && (governing === undefined || pace.pace > governing.pace) ? pace : governing
  }, undefined)

type Input = {
  args: Partial<ThriftAdviseArgs> | undefined
  rateLimits: readonly RateLimit[]
  now: number
  // The time of the last session.measure push, in the clock's milliseconds; undefined when none has been seen.
  measuredAt?: number
}

const rampFrom = (settled: Settled, governing: ThriftGoverningWindow | undefined): Pick<ThriftAdvice, 'workers' | 'reason'> => {
  const { current, min, max, step } = settled
  if (governing === undefined || Math.abs(governing.pace) < PACE_TOLERANCE) return { workers: clampWorkers(current, min, max), reason: 'hold' }
  if (governing.pace < 0) return { workers: clampWorkers(current + step, min, max), reason: 'step_up' }
  return { workers: clampWorkers(current - step, min, max), reason: 'step_down' }
}

export const adviseConcurrency = ({ args, rateLimits, now, measuredAt }: Input): ThriftAdvice => {
  const settled = normalizeAdviceArgs(args)
  const sampled = measuredAt === undefined ? {} : { measuredAt: new Date(measuredAt).toISOString() }
  const openWindows = liveReadings(rateLimits, now)
  const overCeiling = openWindows.filter(({ limit }) => limit.percentUsed >= settled.ceilingPercent)
  if (overCeiling.length > 0) {
    const hasUnknownReset = overCeiling.some(({ resetsAt }) => resetsAt === undefined)
    return { workers: 0, reason: hasUnknownReset ? 'ceiling_reset_unknown' : 'ceiling', ...sampled }
  }
  const isStale = measuredAt !== undefined && now - measuredAt > STALE_AFTER_MS
  if (rateLimits.length === 0 || isStale) {
    return { workers: capWorkersAtMax(settled.current, settled.max), reason: 'unknown', ...sampled }
  }
  const governing = governingOf(openWindows, now)
  return { ...rampFrom(settled, governing), ...(governing === undefined ? {} : { governing }), ...sampled }
}
