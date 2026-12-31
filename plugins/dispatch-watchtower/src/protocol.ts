import type { HostMethods } from 'orca/host'
import type { RoutingConfig } from './routing-schema'

export type Locale = 'zh-CN' | 'en'
export type WakeLevel = 'L1' | 'L2'
export type Level = 'working' | 'waiting' | WakeLevel
export type ResolvedLevel = WakeLevel | 'L3'
export type Trigger = 'human' | 'failures' | 'idle'
export type Limits = { failures: number; idleMs: number }
export type AlertSetting = 'autoWakeCoordinator' | 'notifyOwner'

export function isAlert(level: Level): level is WakeLevel {
  return level === 'L1' || level === 'L2'
}

export type WakeStatus =
  | { kind: 'sent'; bot: string; manual: boolean }
  | { kind: 'cooldown'; until: number }
  | {
      kind:
        | 'home_of_bot'
        | 'no_owner'
        | 'no_dispatch'
        | 'live_active'
        | 'unmatched_workspace'
        | 'auto_wake_disabled'
        | 'incident_cap'
        | 'error'
        | 'pending'
        | 'stale'
        | 'not_sent'
    }
export type WakeState = {
  count: number
  last: Partial<Record<WakeLevel, number>>
  status: WakeStatus
}
export type Quota = {
  checkedAt: number
  state: 'ok' | 'error' | 'unavailable'
  providers: {
    name: 'Antigravity' | 'Codex' | 'Pi'
    ok: boolean
    windows: { group: 'Gemini' | 'Claude / GPT' | ''; span: string; left: number }[]
  }[]
}
export const quotaTtl = (state: Quota['state']) => (state === 'error' ? 30_000 : 300_000)
export type Worker = {
  paneKey: string | null
  terminalId: string | null
  workspaceId: string | null
  workspaceListId: string | null
  sessionId: string | null
  state: 'working' | 'blocked' | 'waiting'
  stateStartedAt: number
  lastActivity: number
  failures: number
  failureSince?: number
  wake?: WakeState
  level: Level
}
export type WorkerView = Worker & { name: string; tag: string; runtime: string; trigger: Trigger }
export type OpenResult =
  | { kind: 'workspace'; chatId: string }
  | { kind: 'focused' | 'stale' | 'unavailable' | 'failed' }

// A card can outlive a pane's session, or share a provider session with another pane.
export function taskTarget(w: Worker) {
  const { workspaceId, workspaceListId, paneKey, terminalId, sessionId, stateStartedAt } = w
  return { workspaceId, workspaceListId, paneKey, terminalId, sessionId, stateStartedAt }
}
export type TaskTarget = ReturnType<typeof taskTarget>

export function sameTarget(w: TaskTarget, target: TaskTarget) {
  return (
    !!target &&
    w.paneKey === target.paneKey &&
    w.terminalId === target.terminalId &&
    w.sessionId === target.sessionId &&
    w.workspaceId === target.workspaceId &&
    w.workspaceListId === target.workspaceListId &&
    w.stateStartedAt === target.stateStartedAt
  )
}

export type Resolved = {
  level: ResolvedLevel
  at: number
  name: string
  tag: string
  runtime: string
}
export type Store = { workers: Worker[]; resolved: Resolved[] }
export type Snapshot = {
  workers: WorkerView[]
  resolved: Resolved[]
  counts: Record<Level, number>
  alertSettings: Record<AlertSetting, boolean>
  limits: Limits
  warning: '' | 'partial' | 'unavailable' | 'capped' | 'storage' | 'scan'
}
type Session = HostMethods['agent.listSessions']['result']['sessions'][number]
export type Inventory = {
  sessions: Pick<Session, 'sessionId' | 'agent' | 'title' | 'updatedAt' | 'running' | 'branch'>[]
  truncated: boolean
}
export type Diagnostic = { kind: 'workers' | 'live' | 'session'; sessionId: string | null }
export type RoutingData = {
  path: string
  models: string[]
  config: RoutingConfig | null
  saved: boolean
  mirrored: boolean
}
type CopyResult = { copied: boolean; command: string }

declare module 'orca' {
  interface PluginRequests {
    'tower.snapshot': { output: Snapshot }
    'tower.setAlertSetting': { input: { key: AlertSetting; value: boolean }; output: Snapshot }
    'tower.clearResolved': { output: Snapshot }
    'worker.open': { input: TaskTarget; output: OpenResult }
    'worker.wake': {
      input: { key: string; sessionId: string | null; level: WakeLevel }
      output: WakeStatus
    }
    'quota.get': { output: Quota }
    'quota.refresh': { output: Quota }
    'watchtower.setLocale': { input: { locale: Locale }; output: { locale: Locale } }
    'sessions.list': { output: Inventory }
    'diagnostic.copy': { input: Diagnostic; output: CopyResult }
    'watchtower.getRouting': { output: RoutingData }
    'watchtower.saveRouting': {
      input: { config: RoutingConfig; previous: RoutingConfig }
      output: RoutingData
    }
    'watchtower.resetRouting': { output: RoutingData }
    'watchtower.copyRouting': { input: RoutingConfig; output: CopyResult }
  }
  interface PluginPanelEvents {
    'tower.changed': Snapshot
  }
}
