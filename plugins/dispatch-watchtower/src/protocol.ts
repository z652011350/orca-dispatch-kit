import type { HostMethods } from 'orca/host'
import type { RoutingConfig } from './routing-schema'

export type Locale = 'zh-CN' | 'en'
export type Level = 'working' | 'L1' | 'L2' | 'L3'
export type Trigger = 'outage' | 'human' | 'failures' | 'idle'
export type Limits = { failures: number; idleMs: number }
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
  outage: boolean
  level: Level
}
export type WorkerView = Worker & { name: string; tag: string; runtime: string; trigger: Trigger }
export type Resolved = {
  level: Exclude<Level, 'working'>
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
  limits: Limits
  warning: '' | 'partial' | 'unavailable' | 'capped' | 'storage' | 'scan'
}
type Session = HostMethods['agent.listSessions']['result']['sessions'][number]
export type Inventory = {
  sessions: Pick<Session, 'sessionId' | 'agent' | 'title' | 'updatedAt' | 'running' | 'branch'>[]
  truncated: boolean
}
export type Diagnostic = { kind: 'workers' | 'session'; sessionId: string | null }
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
    'tower.clearResolved': { output: Snapshot }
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
