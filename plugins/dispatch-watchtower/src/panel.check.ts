import { defineCheck, hostError } from 'orca/testing'
import { defaultRouting } from './routing-schema'
import type { Quota } from './protocol'

const now = Date.now()
const terminal = { title: null, agent: 'codex' }
const metadata = { hostId: 'local', workspaceId: null, createdAt: null, messageCount: 0, totalTokens: 0 }
const results = {
  'workspace.list': { workspaces: [], truncated: false },
  'statusBar.update': { ok: true },
  'agent.listSessions': { sessions: [], truncated: false }
}
const persisted = { plugin: { section: 'sessions' } }
const quota = (left: number): Quota => ({
  state: 'ok',
  checkedAt: now,
  providers: [{ name: 'Codex', ok: true, windows: [{ group: '', span: '5h', left }] }]
})
const requests = { 'quota.get': quota(55) }

export default defineCheck({
  empty: { results, requests },
  waiting: {
    results,
    requests,
    settings: { language: 'zh-CN', notifyOwner: true },
    storage: {
      'tower.v1': {
        workers: [
          {
            terminalId: 'approval',
            paneKey: 'approval',
            sessionId: 'session-demo',
            workspaceId: null,
            workspaceListId: null,
            state: 'blocked',
            level: 'L3',
            outage: true,
            failures: 0,
            stateStartedAt: now - 1_500_000,
            lastActivity: now - 1_500_000
          }
        ],
        resolved: [{ level: 'L3', at: now - 1_800_000, name: 'Review', tag: 'past', runtime: 'chat' }]
      }
    }
  },
  busy: {
    requests,
    settings: { autoWakeCoordinator: false },
    results: {
      ...results,
      'workspace.list': {
        workspaces: [
          { id: 'work', name: 'Build', kind: 'worktree', path: 'demo', branch: 'main', hostId: 'local' }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          { ...terminal, terminalId: 'compile', state: 'working', stateStartedAt: now },
          { ...terminal, terminalId: 'lint', state: 'working', stateStartedAt: now - 660_000 },
          { ...terminal, terminalId: 'review', state: 'working', stateStartedAt: now - 1_380_000 },
          {
            ...terminal,
            terminalId: 'release',
            state: 'waiting',
            stateStartedAt: now,
            sessionId: 'session-demo'
          }
        ]
      }
    }
  },
  chinese: {
    requests: { 'quota.get': quota(10) },
    settings: { language: 'zh-CN', autoWakeCoordinator: false },
    results: {
      ...results,
      'workspace.list': {
        workspaces: [
          {
            id: 'work',
            name: 'project',
            kind: 'worktree',
            path: 'demo/project',
            branch: 'feature/long-branch-name-for-the-sidebar',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            ...terminal,
            terminalId: 'structured-agent-session-9e5c9f00-0000-4000-8000-000000000000',
            state: 'working',
            stateStartedAt: now - 740_000
          }
        ]
      }
    }
  },
  routing: {
    results,
    persisted: { plugin: { section: 'routing' } },
    requests: {
      'quota.get': quota(14),
      'watchtower.getRouting': {
        config: defaultRouting(),
        saved: false,
        mirrored: true,
        models: [],
        path: 'routing.json'
      }
    }
  },
  sessions: {
    persisted,
    results: {
      ...results,
      'agent.listSessions': {
        truncated: false,
        sessions: [
          {
            ...metadata,
            sessionId: 'past-a',
            title: 'Review the migration',
            agent: 'codex',
            branch: 'main',
            updatedAt: now - 720_000,
            running: false
          },
          {
            ...metadata,
            sessionId: 'past-b',
            title: '验证验收条件',
            agent: 'pi',
            branch: 'demo',
            updatedAt: now - 820_000,
            running: false
          },
          {
            ...metadata,
            sessionId: 'unsupported id',
            title: 'Metadata only',
            agent: 'codex',
            branch: null,
            updatedAt: now - 900_000,
            running: false
          }
        ]
      }
    }
  },
  unavailable: {
    persisted,
    results: { ...results, 'agent.listSessions': hostError('unavailable') }
  }
})
