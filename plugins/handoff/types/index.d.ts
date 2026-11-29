export type Offer = {
  signal: 'strong' | 'weak'
  contextTokens: number
  hasHeldPrompt: boolean
  isBusy: boolean
}

export type Writing = { isWriting: true; stage: 'note' | 'wait' }

export type BandState = Offer | Writing

export type ThriftAdviseArgs = {
  current: number
  ceilingPercent?: number
  min?: number
  max?: number
  step?: number
}

export type ThriftAdviceReason = 'step_up' | 'step_down' | 'hold' | 'ceiling' | 'ceiling_reset_unknown' | 'unknown'

export type ThriftGoverningWindow = { kind: string; percentUsed: number; pace: number }

export type ThriftAdvice = {
  workers: number
  reason: ThriftAdviceReason
  governing?: ThriftGoverningWindow
  measuredAt?: string
}

export type Thrift = {
  advise: (args: ThriftAdviseArgs) => Promise<ThriftAdvice>
}

declare module 'claude-code' {
  interface EngineInterface {
    thrift: Thrift
  }

  interface PluginState {
    handoff: { offer: Shaped<BandState | null> }
  }
}
