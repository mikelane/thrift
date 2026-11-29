export type RateLimit = { kind: string; percentUsed: number; resetsAt?: string }

export type AdviceArgs = { current: number; ceiling?: number; min?: number; max?: number; step?: number }

export type AdviceReason = 'ramp_up' | 'step_down' | 'hold' | 'ceiling' | 'ceiling_no_reset' | 'unknown'

export type Governing = { kind: string; percentUsed: number; pace: number }

export type Advice = { workers: number; reason: AdviceReason; governing?: Governing; sampledAt?: string }

type Settled = { current: number; ceiling: number; min: number; max: number; step: number }

export const DEFAULT_CEILING = 80
export const DEFAULT_MIN = 1
export const DEFAULT_MAX = 4
export const DEFAULT_STEP = 1
export const STALE_AFTER_MS = 5 * 60 * 1000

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

const elapsedShare = (resetsAt: number, now: number, windowMs: number): number => {
  const elapsed = windowMs - (resetsAt - now)
  return Math.min(1, Math.max(0, elapsed / windowMs))
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0

const countOr = (value: unknown, fallback: number): number => (isCount(value) ? value : fallback)

export const normalizeAdviceArgs = (args: Partial<AdviceArgs> | undefined): Settled => {
  const given = args ?? {}
  const max = countOr(given.max, DEFAULT_MAX)
  return {
    current: countOr(given.current, 0),
    ceiling: countOr(given.ceiling, DEFAULT_CEILING),
    min: Math.min(countOr(given.min, DEFAULT_MIN), max),
    max,
    step: countOr(given.step, DEFAULT_STEP),
  }
}

export const clampWorkers = (count: number, min: number, max: number): number => Math.max(min, Math.min(max, count))

type Reading = { limit: RateLimit; resetsAt: number | undefined }

const unresetReadings = (rateLimits: readonly RateLimit[], now: number): Reading[] =>
  rateLimits
    .map(limit => ({ limit, resetsAt: parseResetsAt(limit.resetsAt) }))
    .filter(({ resetsAt }) => resetsAt === undefined || resetsAt > now)

const paceOf = ({ limit, resetsAt }: Reading, now: number): Governing | undefined => {
  const windowMs = windowLengthMs(limit.kind)
  if (windowMs === undefined || resetsAt === undefined) return undefined
  const elapsedPercent = elapsedShare(resetsAt, now, windowMs) * 100
  return { kind: limit.kind, percentUsed: limit.percentUsed, pace: limit.percentUsed - elapsedPercent }
}

const governingOf = (readings: readonly Reading[], now: number): Governing | undefined =>
  readings.reduce<Governing | undefined>((governing, reading) => {
    const pace = paceOf(reading, now)
    return pace !== undefined && (governing === undefined || pace.pace > governing.pace) ? pace : governing
  }, undefined)

type Input = {
  args: Partial<AdviceArgs> | undefined
  rateLimits: readonly RateLimit[]
  now: number
  // The time of the last session.measure push, in the clock's milliseconds; undefined when none has been seen.
  sampledAt?: number
}

const rampFrom = (settled: Settled, governing: Governing | undefined): Pick<Advice, 'workers' | 'reason'> => {
  const { current, min, max, step } = settled
  if (governing === undefined || Math.abs(governing.pace) < PACE_TOLERANCE) return { workers: clampWorkers(current, min, max), reason: 'hold' }
  if (governing.pace < 0) return { workers: Math.min(max, current + step), reason: 'ramp_up' }
  return { workers: Math.max(min, current - step), reason: 'step_down' }
}

export const adviseConcurrency = ({ args, rateLimits, now, sampledAt }: Input): Advice => {
  const settled = normalizeAdviceArgs(args)
  const sampled = sampledAt === undefined ? {} : { sampledAt: new Date(sampledAt).toISOString() }
  const live = unresetReadings(rateLimits, now)
  const overCeiling = live.filter(({ limit }) => limit.percentUsed >= settled.ceiling)
  if (overCeiling.length > 0) {
    const hasUnknownReset = overCeiling.some(({ resetsAt }) => resetsAt === undefined)
    return { workers: 0, reason: hasUnknownReset ? 'ceiling_no_reset' : 'ceiling', ...sampled }
  }
  const isStale = sampledAt !== undefined && now - sampledAt > STALE_AFTER_MS
  if (rateLimits.length === 0 || isStale) {
    return { workers: clampWorkers(settled.current, settled.min, settled.max), reason: 'unknown', ...sampled }
  }
  const governing = governingOf(live, now)
  return { ...rampFrom(settled, governing), ...(governing === undefined ? {} : { governing }), ...sampled }
}
