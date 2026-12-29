import { mock } from 'node:test'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { writeClipboard } from './clipboard.mjs'

test('the closed-panel timer crosses both thresholds and cancels after completion', async () => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  let worker
  try {
    const host = mockHost({
      results: {
        'agent.listSessions': { sessions: [], truncated: false },
        'workspace.list': { workspaces: [], truncated: false },
        'statusBar.update': { ok: true }
      }
    })
    worker = await mountWorker({ ...main, default: (orca) => main.default(orca, async () => '') }, { host })
    const status = (state) =>
      worker.emit('agent.status.changed', {
        workspaceId: null,
        paneKey: 'demo',
        state,
        receivedAt: Date.now()
      })
    await status('working')
    mock.timers.tick(600_000)
    assert.equal((await worker.request('tower.snapshot')).counts.L1, 1)
    mock.timers.tick(600_000)
    assert.equal((await worker.request('tower.snapshot')).counts.L2, 1)
    await status('working')
    await status('done')
    const posts = worker.posts.length
    mock.timers.tick(600_000)
    assert.equal((await worker.request('tower.snapshot')).workers.length, 0)
    assert.equal(worker.posts.length, posts)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker?.deactivate()
    mock.timers.reset()
  }
})

test('copy sends plain text only to a fixed writer, falls back on errors', () => {
  const command = 'orca orchestration worker-list --json'
  const writer = (path, argv, options) => {
    assert.equal(path, '/usr/bin/pbcopy')
    assert.deepEqual(argv, [])
    assert.equal(options.shell, false)
    assert.equal(options.input, command)
    return { status: 0 }
  }
  assert.equal(writeClipboard(command, writer, 'darwin'), true)
  assert.equal(
    writeClipboard(command, () => ({ status: 1 }), 'linux'),
    false
  )
  assert.equal(writeClipboard(command, writer, 'unsupported'), false)
})

test('a stale tool callback defers idle L1 and L2 when chat history is fresher at each boundary', async () => {
  const start = 1_800_000_000_000
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  let worker
  try {
    const host = mockHost({
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'agents.list': { agents: [] },
        'statusBar.update': { ok: true }
      }
    })
    worker = await mountWorker({ ...main, default: (orca) => main.default(orca, async () => '') }, { host })
    const sessionId = 'chat-demo'
    await worker.emit('agent.status.changed', {
      workspaceId: 'work',
      paneKey: 'structured-agent-session-demo',
      terminalId: 'term',
      sessionId,
      state: 'working',
      receivedAt: start
    })
    await worker.hooks.fire('agent.tool.after', {
      workspaceId: 'work',
      terminalId: 'term',
      agent: 'codex',
      tool: 'build',
      input: null,
      output: { ok: true }
    })
    const update = (updatedAt) =>
      host.respond('agent.listSessions', {
        sessions: [
          {
            sessionId,
            updatedAt,
            agent: 'codex',
            title: 'discard',
            hostId: 'local',
            workspaceId: 'work',
            createdAt: start,
            messageCount: 1,
            totalTokens: 0,
            running: true,
            branch: null
          }
        ],
        truncated: false
      })
    const snapshot = () => worker.request('tower.snapshot')
    update(start + 590_000)
    mock.timers.tick(600_000)
    assert.equal((await snapshot()).counts.working, 1)
    mock.timers.tick(589_999)
    assert.equal((await snapshot()).counts.working, 1)
    mock.timers.tick(1)
    assert.equal((await snapshot()).counts.L1, 1)
    update(start + 1_780_000)
    mock.timers.tick(600_000)
    assert.equal((await snapshot()).counts.working, 1)
    assert.equal((await snapshot()).workers[0].lastActivity, start + 1_780_000)
    assert.equal(host.callsOf('agent.listSessions').length, 3)
    assert.deepEqual(worker.logs, [])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker?.deactivate()
    mock.timers.reset()
  }
})
