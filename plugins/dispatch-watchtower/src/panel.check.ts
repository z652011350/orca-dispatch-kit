import { defineCheck, hostError } from 'orca/testing'

const now = Date.now()
const terminal = { title: null, agent: 'codex' }
const metadata = { hostId: 'local', workspaceId: null, createdAt: null, messageCount: 0, totalTokens: 0 }
const results = {
  'workspace.list': { workspaces: [], truncated: false },
  'statusBar.update': { ok: true },
  'agent.listSessions': { sessions: [], truncated: false }
}
const persisted = { plugin: { section: 'sessions' } }

export default defineCheck({
  empty: { results },
  busy: {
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
          { ...terminal, terminalId: 'lint', state: 'working', stateStartedAt: now - 360_000 },
          { ...terminal, terminalId: 'review', state: 'working', stateStartedAt: now - 780_000 },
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
    settings: { language: 'zh-CN' },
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
            stateStartedAt: now - 540_000
          }
        ]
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
