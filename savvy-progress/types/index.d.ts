export type Phase = 'plan' | 'design' | 'delegate' | 'review' | 'close'

export type PlannedTask = {
  title: string
  tier: string
  after: number[]
}

export type Flow = {
  title: string
  total: number
  done: number
  running: number
  phase: Phase
  isFinished: boolean
  tasks: PlannedTask[]
  /** What drives the bar: the progress tool, the task list, or agents alone. */
  source?: 'tool' | 'tasks' | 'agents'
  /** No update since the last prompt: the task list may take over, and the next prompt clears it. */
  isStale?: boolean
}

/** What a crab is doing now, as a costume key; `next` waits out the hold so costumes do not flicker; `idleAt` is when its last tool returned. */
export type Activity = { cur: string; since: number; next?: string; idleAt?: number }

export type AgentStatus = 'running' | 'done' | 'failed'

export type AgentRun = {
  id: string
  agentId?: string
  type: string
  description: string
  model: string
  effort?: string
  status: AgentStatus
  startedAt: number
  endedAt?: number
  contextTokens: number
  contextMax: number
  tokens: number
  costUsd: number
  steps: number
  round: number
  /** Self-reported by the worker through the `step` tool. */
  stepDone?: number
  stepTotal?: number
  stepNote?: string
  /** The tool the agent is using now, as a costume. */
  activity?: Activity
}

/** The main session's current or last turn, for the automatic bar. */
export type Turn = {
  id: string
  startedAt: number
  /** Tool calls the main session finished this turn. */
  steps: number
  lastStepAt: number
  isActive: boolean
  endedAt?: number
  /** The person closed the bar for this turn. */
  isHidden?: boolean
  /** What the session had cost (main and helpers) when the turn began: the bar shows the cost since. */
  costAtStart?: number
  /** What the turn cost, fixed when it ended. */
  costFinal?: number
}

/** A command Claude started in the background. */
export type BgTask = {
  id: string
  label: string
  startedAt: number
  status: 'running' | 'completed' | 'failed' | 'killed'
  endedAt?: number
}

/** The main session's context window, as the status line reads it. */
export type ContextUse = { tokens?: number; window: number; percent?: number }


export type Panel = {
  isCompact: boolean
  isDoneCollapsed: boolean
  autoOpenedFor: string
}

declare module 'claude-code' {
  interface PluginState {
    'savvy-progress': {
      flow: Flow | null
      agents: AgentRun[]
      panel: Panel
      now: number
      taskList: Record<string, { status: string; label: string }>
      turn: Turn | null
      /** Tokens the whole chat used, main and helpers; never reset by a new flow. */
      chatTokens: number
      /** The chat's cost as the app's /cost totals it; null until the app reports one. */
      chatCost: number | null
      /** Time the main session spent working in finished turns. */
      workMs: number
      act: Activity | null
      /** An estimate of the main model request still streaming; 0 when none is out. */
      stepCost: number
      /** Everything the session has spent, main and helpers; never reset by a new flow. */
      spend: number
      bgTasks: BgTask[]
      /** A compaction the panel's Compact chip started is running. */
      compacting: boolean
      ctx: ContextUse | null
    }
  }
}
