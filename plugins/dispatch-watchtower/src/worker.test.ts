import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { JsonValue, PluginEvents } from 'orca/worker'
import { diagnostic } from './diagnostics'
import { assess, limits } from './health'
import { messages, resolveLocale, statusBar, triggerText } from './i18n'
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
  assert.deepEqual(stalled.resolved, [])
  assert.equal(stalled.workers.length, 1)
  assert.equal(stalled.workers[0].level, 'L2')
  assert.equal(triggerText(messages.en, stalled.workers[0], stalled.limits), '4 consecutive tool failures')
  assert.equal(stalled.counts.L2, 1)
  assert.ok(JSON.stringify(host.callsOf('statusBar.update')).includes('1 active · L2:1'))
  assert.equal(host.callsOf('notifications.show').length, 0)
  assert.ok(!JSON.stringify(host.data().storage).includes('discard'))
  await tool({ exitCode: 0 })
  const recovered = (await snapshot()).workers[0]
  assert.equal(recovered.failures, 0)
  assert.equal(recovered.level, 'working')
  await status({ state: 'done' })
  assert.equal((await snapshot()).workers.length, 0)
  assert.deepEqual(
    (await snapshot()).resolved.map((row) => row.level),
    ['L2']
  )
  assert.equal(worker.posts.at(-1)?.event, 'tower.changed')
})

test('silence uses state start and the last tool activity, with exact future deadlines', async () => {
  await start()
  const now = Date.now()
  await status({ mainAgent: { state: 'working', stateStartedAt: now - 305_000 } })
  const first = await snapshot()
  assert.equal(first.counts.L1, 1)
  assert.match(triggerText(messages.en, first.workers[0], first.limits, now), /5 min/)
  assert.equal(
    triggerText(messages['zh-CN'], first.workers[0], first.limits, now + 240000),
    '静默 9 分钟（阈值 5 分钟）'
  )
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
  assert.equal((await snapshot()).resolved.length, 0)
  assert.equal((await snapshot()).workers.length, 1)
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
  assert.equal((await snapshot()).workers[0].name, 'demo / feature')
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
  assert.equal((await snapshot()).resolved.length, 0)
  assert.equal((await snapshot()).workers.length, 1)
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
  await status({ state: 'done', title: 'Retired' })
  const data = await snapshot()
  assert.equal(data.workers[0].name, 'Transient title')
  assert.equal(data.workers[0].sessionId, 'next')
  assert.ok(!JSON.stringify(host.data().storage).includes('Transient title'))
  await status({ sessionId: 'another' })
  assert.equal((await snapshot()).workers[0].name, '')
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

test('resolved history stays bounded even as workspaces and workers finish', async () => {
  await start()
  for (let i = 0; i < 27; i++) {
    await status({ state: 'waiting', sessionId: `run-${i}` })
    await status({ state: 'done', sessionId: `run-${i}` })
  }
  const data = await snapshot()
  assert.equal(data.resolved.length, 25)
  assert.equal(data.resolved[0].tag, 'run26')
  assert.equal(data.resolved.at(-1)?.tag, 'run2')
})

test('localized status totals include healthy workers, omit zeros and sort by urgency', () => {
  assert.equal(resolveLocale('auto', 'zh-Hant'), 'zh-CN')
  assert.equal(resolveLocale('en', 'zh-CN'), 'en')
  assert.equal(resolveLocale('auto', 'fr'), 'en')
  const counts = { working: 0, L1: 0, L2: 0, L3: 0 }
  assert.equal(statusBar(counts, 'en').text, 'Idle')
  assert.equal(statusBar(counts, 'zh-CN').text, '空闲')
  assert.equal(statusBar(counts, 'en').tone, 'neutral')
  counts.working = 2
  assert.equal(statusBar(counts, 'en').text, '2 active · OK')
  assert.equal(statusBar(counts, 'zh-CN').text, '运行 2 · 正常')
  assert.equal(statusBar(counts, 'zh-CN').tone, 'success')
  counts.working = 1
  counts.L1 = 1
  assert.equal(statusBar(counts, 'zh-CN').text, '2 活跃 · L1:1')
  assert.equal(statusBar(counts, 'en').tone, 'warning')
  counts.L3 = 1
  assert.equal(statusBar(counts, 'en').text, '3 active · L3:1 · L1:1')
  const bar = statusBar(counts, 'zh-CN')
  assert.equal(bar.tone, 'danger')
  assert.match(bar.tooltip, /3 活跃 = 正常 1 \+ L1:1 \+ L2:0 \+ L3:1/)
  assert.match(bar.tooltip, /协调者自查.*异构二诊.*人工决策/)
})

test('panel reports auto locale for the bar, notifications and restarts', async () => {
  const host = await start(mockHost({ results, settings: { notifyOwner: true, language: 'auto' } }))
  await worker.request('watchtower.setLocale', { locale: 'zh-CN' })
  await status({ state: 'blocked' })
  assert.match(JSON.stringify(host.callsOf('statusBar.update').at(-1)), /1 活跃 · L3:1/)
  assert.match(JSON.stringify(host.callsOf('notifications.show')), /需要人工拍板/)
  await worker.deactivate()
  await start(host)
  assert.match(JSON.stringify(host.callsOf('statusBar.update').at(-1)), /1 活跃 · L3:1/)
  assert.equal(host.callsOf('notifications.show').length, 1)
})

test('workspace labels, UUID tags and severity order survive transitions and clearing history', async () => {
  await start()
  await worker.emit('workspace.created', {
    workspaceId: 'work',
    workspaceListId: 'list',
    kind: 'worktree',
    path: 'demo/repo',
    branch: 'feature'
  })
  const id = '9e5c9f00-0000-4000-8000-000000000000'
  const chat = { paneKey: 'structured-agent-session-' + id, sessionId: id, terminalId: undefined }
  const now = Date.now()
  for (const [terminalId, age] of [
    ['old', 3000],
    ['recent', 1000],
    ['l1', 360000],
    ['l2', 700000]
  ] as const) {
    await status({ terminalId, paneKey: terminalId, sessionId: terminalId, receivedAt: now - age })
  }
  await status({ ...chat, state: 'waiting' })
  const data = await snapshot()
  assert.deepEqual(
    data.workers.map((w) => w.level),
    ['L3', 'L2', 'L1', 'working', 'working']
  )
  assert.deepEqual(
    data.workers.slice(-2).map((w) => w.terminalId),
    ['recent', 'old']
  )
  assert.equal(data.workers[0].name, 'repo / feature')
  assert.equal(data.workers[0].tag, '9e5c9f')
  assert.equal(data.workers[0].runtime, 'chat')
  await status({ ...chat, state: 'done' })
  const resolved = (await snapshot()).resolved
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0].name, 'repo / feature')
  assert.equal(resolved[0].tag, '9e5c9f')
  const cleared = await worker.request('tower.clearResolved')
  assert.deepEqual(cleared.resolved, [])
  assert.equal(cleared.counts.L2, 1)
  assert.equal(cleared.counts.L1, 1)
})

test('explicit language wins over native locale and stale v0.1 alerts stay out of active status', async () => {
  const host = await start(
    mockHost({
      results,
      settings: { language: 'zh-CN' },
      storage: {
        'tower.v1': {
          workers: [],
          alerts: [{ at: 1, worker: 'term', level: 'L1', sessionId: 'former', reason: 'stale' }]
        }
      }
    })
  )
  await worker.request('watchtower.setLocale', { locale: 'en' })
  assert.match(JSON.stringify(host.callsOf('statusBar.update').at(-1)), /空闲/)
  assert.deepEqual(
    (await snapshot()).resolved.map((r) => r.tag),
    ['former']
  )
  assert.ok(!JSON.stringify(host.data().storage).includes('stale'))
})

test('pane-only sessions require a fresh status after restart and never create phantom recoveries', async () => {
  const host = await start()
  await status({ terminalId: undefined, state: 'blocked' })
  assert.equal((await snapshot()).counts.L3, 1)
  await worker.deactivate()
  await start(host)
  assert.equal((await snapshot()).workers.length, 0)
  assert.equal((await snapshot()).resolved.length, 0)
  await status({ terminalId: undefined, state: 'working' })
  assert.equal((await snapshot()).counts.working, 1)
})
