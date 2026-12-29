import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { JsonValue, PluginEvents } from 'orca/worker'
import { diagnostic } from './diagnostics'
import { assess, limits } from './health'
import * as main from './worker'

const results = {
  'workspace.list': { workspaces: [], truncated: false },
  'statusBar.update': { ok: true },
  'notifications.show': { delivered: true }
}
let worker: TestWorker
let mounted = false
async function start(host = mockHost({ results })) {
  worker = await mountWorker(main, { host })
  mounted = true
  return host
}
afterEach(async () => {
  if (mounted) {
    mounted = false
    await worker.deactivate()
    assert.deepEqual(worker.refusals, [])
    assert.deepEqual(worker.logs, [])
  }
})

function status(fields: Partial<PluginEvents['agent.status.changed']> = {}) {
  return worker.emit('agent.status.changed', {
    workspaceId: 'work',
    paneKey: 'pane',
    terminalId: 'term',
    sessionId: 'session-demo',
    state: 'working',
    receivedAt: Date.now(),
    ...fields
  })
}
function tool(output: JsonValue, terminalId = 'term') {
  return worker.hooks.fire('agent.tool.after', {
    workspaceId: 'work',
    agent: 'codex',
    terminalId,
    tool: 'build',
    input: { task: 'discard' },
    output
  })
}
const snapshot = () => worker.request('tower.snapshot')

test('consecutive failures cross L1 and L2 once each, success resets, done retires', async () => {
  const host = await start()
  await status()
  assert.equal((await tool({ exitCode: 1 })).kind, 'continue')
  assert.equal((await snapshot()).workers[0].level, 'working')
  await tool({ is_error: true })
  assert.equal((await snapshot()).workers[0].level, 'L1')
  await tool({ success: false })
  await tool({ exit_code: 2, stderr: 'discard' })
  const stalled = await snapshot()
  assert.deepEqual(
    stalled.alerts.map((a) => a.level),
    ['L2', 'L1']
  )
  assert.equal(stalled.counts.L2, 1)
  assert.ok(JSON.stringify(host.callsOf('statusBar.update')).includes('Working 0 · L1 0 · L2 1 · L3 0'))
  assert.equal(host.callsOf('notifications.show').length, 0)
  assert.ok(!JSON.stringify(host.data().storage).includes('discard'))
  await tool({ exitCode: 0 })
  const recovered = (await snapshot()).workers[0]
  assert.equal(recovered.failures, 0)
  assert.equal(recovered.level, 'working')
  await status({ state: 'done' })
  assert.equal((await snapshot()).workers.length, 0)
  assert.equal((await snapshot()).alerts.length, 2)
  assert.equal(worker.posts.at(-1)?.event, 'tower.changed')
})

test('silence uses state start and the last tool activity, with exact future deadlines', async () => {
  await start()
  const now = Date.now()
  await status({ mainAgent: { state: 'working', stateStartedAt: now - 305_000 } })
  const first = await snapshot()
  assert.equal(first.counts.L1, 1)
  assert.match(first.alerts[0].reason, /5 min/)
  const next = assess(first.workers[0], now, limits({})).next
  assert.equal(next, now + 295_000)
  assert.equal(assess(first.workers[0], next, limits({})).level, 'L2')
  await tool('unstructured response')
  assert.equal((await snapshot()).counts.working, 1)
  await status({ state: 'waiting' })
  assert.equal(assess((await snapshot()).workers[0], now + 900_000, limits({})).level, 'L3')
})

test('thresholds and outage handling are independent, owner notifications are opt-in', async () => {
  const host = await start(
    mockHost({ results, settings: { failureThreshold: 1, idleMinutes: 1, notifyOwner: true } })
  )
  await status({ mainAgent: { state: 'working', stateStartedAt: Date.now() - 125_000 } })
  assert.equal((await snapshot()).counts.L2, 1)
  await tool({ ok: true })
  await tool({ ok: false })
  assert.equal((await snapshot()).counts.L1, 1)
  await tool({ statusCode: 503, ok: false })
  await tool({ status: 429 })
  const data = await snapshot()
  assert.equal(data.counts.L3, 1)
  assert.equal(data.workers[0].failures, 0)
  assert.equal(host.callsOf('notifications.show').length, 1)
  await tool({ ok: true })
  assert.equal((await snapshot()).counts.working, 1)
})

test('waiting, blocked and resumed are distinct from tool failures and deduplicated', async () => {
  const host = await start()
  await status({ state: 'blocked' })
  await status({ state: 'waiting' })
  assert.equal((await snapshot()).alerts.length, 1)
  assert.equal(host.callsOf('notifications.show').length, 0)
  await status()
  assert.equal((await snapshot()).counts.working, 1)
})

test('interleaved terminals, pane identification, workspace removal and session reuse', async () => {
  await start()
  await worker.emit('workspace.created', {
    workspaceId: 'work',
    workspaceListId: 'list',
    kind: 'worktree',
    path: 'demo',
    branch: 'feature'
  })
  await status({ terminalId: undefined, workspaceListId: 'list' })
  await status({ workspaceListId: 'list' })
  assert.equal((await snapshot()).workers[0].name, 'feature · term')
  await tool({ ok: false })
  await tool({ ok: false }, 'second')
  await worker.hooks.fire('agent.tool.after', {
    workspaceId: 'work',
    agent: 'codex',
    tool: 'build',
    input: null,
    output: { ok: false }
  })
  assert.equal((await snapshot()).counts.working, 2)
  await tool({ ok: false })
  assert.equal((await snapshot()).counts.L1, 1)
  await status({ sessionId: 'new-session' })
  assert.equal((await snapshot()).counts.working, 2)
  await worker.emit('workspace.removed', {
    workspaceId: 'work',
    workspaceListId: 'list',
    kind: 'worktree',
    path: 'demo'
  })
  assert.equal((await snapshot()).workers.length, 0)
})

test('restart restores counters, reconciles with agents.list and never replays an alert', async () => {
  const host = await start()
  await status({ workspaceListId: 'list' })
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
  await worker.deactivate()
  host.respond('workspace.list', {
    workspaces: [
      { id: 'list', name: 'Demo', kind: 'worktree', path: 'demo', branch: 'main', hostId: 'local' }
    ],
    truncated: false
  })
  host.respond('agents.list', {
    agents: [
      {
        terminalId: 'term',
        title: null,
        agent: 'codex',
        state: 'working',
        stateStartedAt: Date.now(),
        sessionId: 'session-demo'
      }
    ]
  })
  await start(host)
  assert.equal((await snapshot()).workers[0].failures, 2)
  assert.equal((await snapshot()).alerts.length, 1)
  assert.deepEqual(host.callsOf('agents.list'), [{ workspaceId: 'list' }])
})

test('history is requested on demand and excluded from storage and posts', async () => {
  const host = await start()
  assert.equal(host.callsOf('agent.listSessions').length, 0)
  host.respond('agent.listSessions', {
    sessions: [
      {
        sessionId: 'past',
        title: 'Local history',
        agent: 'pi',
        branch: null,
        updatedAt: 1,
        running: false,
        hostId: 'local',
        workspaceId: null,
        createdAt: null,
        messageCount: 0,
        totalTokens: 0
      }
    ],
    truncated: true
  })
  const inventory = await worker.request('sessions.list')
  assert.equal(inventory.sessions[0].sessionId, 'past')
  assert.equal(inventory.truncated, true)
  assert.deepEqual(host.callsOf('agent.listSessions'), [{ limit: 50 }])
  assert.ok(!JSON.stringify([host.data().storage, worker.posts]).includes('Local history'))
  assert.ok(!host.calls.some((c) => c.method.startsWith('terminal.') || c.method === 'agent.resume'))
})

test('diagnostics build fixed commands and reject arbitrary session syntax', () => {
  assert.equal(
    diagnostic({ kind: 'workers', sessionId: null }),
    'orca orchestration worker-list --terminal-state active --json'
  )
  assert.match(diagnostic({ kind: 'session', sessionId: 'id-1' }), /ask_session.py ask "id-1"/)
  for (const sessionId of [null, '-flag', 'invalid "id"', 'line\nbreak', '$(demo)']) {
    assert.match(diagnostic({ kind: 'session', sessionId }), /ask_session.py search "failure"/)
  }
})

test('a status joins provisional pane and terminal records without losing failures', async () => {
  await start()
  await status({ terminalId: undefined })
  await tool({ error: true })
  await status()
  await tool({ error: true })
  const data = await snapshot()
  assert.equal(data.workers.length, 1)
  assert.equal(data.workers[0].sessionId, 'session-demo')
  assert.equal(data.counts.L1, 1)
  await status({ terminalId: 'replacement', sessionId: undefined })
  assert.equal((await snapshot()).counts.working, 1)
  assert.equal((await snapshot()).workers[0].sessionId, null)
})

test('late completion from an old session does not retire the replacement', async () => {
  const host = await start()
  await status()
  await status({ sessionId: 'next', title: 'Transient title' })
  await status({ state: 'done' })
  const data = await snapshot()
  assert.equal(data.workers[0].name, 'Transient title')
  assert.equal(data.workers[0].sessionId, 'next')
  assert.ok(!JSON.stringify(host.data().storage).includes('Transient title'))
})

test('unclassified output is activity only and silent thresholds stay bounded', async () => {
  await start()
  await tool({ isError: true })
  await tool({ content: 'no structured outcome' })
  assert.equal((await snapshot()).workers[0].failures, 1)
  await tool({ isError: false })
  assert.equal((await snapshot()).workers[0].failures, 0)
  assert.deepEqual(limits({ failureThreshold: 0, idleMinutes: -1 }), limits({}))
})

test('the feed stays bounded even as workspaces and workers finish', async () => {
  await start()
  for (let i = 0; i < 27; i++) {
    await status({ state: 'waiting', sessionId: `run-${i}` })
    await status({ state: 'done', sessionId: `run-${i}` })
  }
  const data = await snapshot()
  assert.equal(data.alerts.length, 25)
  assert.equal(data.alerts[0].sessionId, 'run-26')
  assert.equal(data.alerts.at(-1)?.sessionId, 'run-2')
})
