import type { HostMethods } from 'orca/host'

export type Level = 'working' | 'L1' | 'L2' | 'L3'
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

export type Alert = {
  level: Exclude<Level, 'working'>
  at: number
  worker: string
  sessionId: string | null
  reason: string
}

export type Store = { workers: Worker[]; alerts: Alert[] }
export type Snapshot = {
  workers: (Worker & { name: string })[]
  alerts: Alert[]
  counts: Record<Level, number>
  warning: string
}
type Session = HostMethods['agent.listSessions']['result']['sessions'][number]
export type Inventory = {
  sessions: Pick<Session, 'sessionId' | 'agent' | 'title' | 'updatedAt' | 'running' | 'branch'>[]
  truncated: boolean
}
export type Diagnostic = { kind: 'workers' | 'session'; sessionId: string | null }

declare module 'orca' {
  interface PluginRequests {
    'tower.snapshot': { output: Snapshot }
    'sessions.list': { output: Inventory }
    'diagnostic.copy': { input: Diagnostic; output: { copied: boolean; command: string } }
  }
  interface PluginPanelEvents {
    'tower.changed': Snapshot
  }
}
