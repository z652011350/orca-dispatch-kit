import { afterEach, assert, hostError, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { JsonValue, OrcaWorkerApi, PluginEvents } from 'orca/worker'
import { refreshActivity } from './liveness'
import { diagnostic } from './diagnostics'
import { assess, limits } from './health'
import { messages, resolveLocale, statusBar, triggerText } from './i18n'
import * as main from './worker'

const results = {
  'workspace.list': { workspaces: [], truncated: false },
  'agent.listSessions': { sessions: [], truncated: false },
  'agents.list': { agents: [] },
  'statusBar.update': { ok: true },
  'notifications.show': { delivered: true }
}
let worker: TestWorker
let mounted = false
async function start(
  host = mockHost({ results }),
  run: typeof import('./local-process.mjs').execute = async () => ''
) {
  worker = await mountWorker({ ...main, default: (orca) => main.default(orca, run) }, { host })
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
  assert.ok(JSON.stringify(host.callsOf('statusBar.update')).includes('1 task · L2:1'))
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
  await status({ mainAgent: { state: 'working', stateStartedAt: now - 605_000 } })
  const first = await snapshot()
  assert.equal(first.counts.L1, 1)
  assert.match(triggerText(messages.en, first.workers[0], first.limits, now), /10 min/)
  assert.equal(
    triggerText(messages['zh-CN'], first.workers[0], first.limits, now + 240000),
    '静默 14 分钟（阈值 10 分钟）'
  )
  const next = assess(first.workers[0], now, limits({})).next
  assert.equal(next, now + 595_000)
  assert.equal(assess(first.workers[0], next, limits({})).level, 'L2')
  await tool('unstructured response')
  assert.equal((await snapshot()).counts.working, 1)
  await status({ state: 'waiting' })
  assert.deepEqual(assess((await snapshot()).workers[0], now + 1_800_000, limits({})), {
    level: 'waiting',
    trigger: 'human',
    next: Infinity
  })
})

test('only entering L2 notifies an opted-in owner, by silence or explicit failures', async () => {
  const host = await start(
    mockHost({ results, settings: { failureThreshold: 1, idleMinutes: 1, notifyOwner: true } })
  )
  await status({ mainAgent: { state: 'working', stateStartedAt: Date.now() - 125_000 } })
  assert.equal((await snapshot()).counts.L2, 1)
  assert.equal(host.callsOf('notifications.show').length, 1)
  await tool({ ok: true })
  await tool({ ok: false })
  assert.equal((await snapshot()).counts.L1, 1)
  assert.equal(host.callsOf('notifications.show').length, 1)
  await tool({ statusCode: 503, ok: false })
  await tool({ status: 429 })
  const data = await snapshot()
  assert.equal(data.counts.L2, 1)
  assert.equal(data.workers[0].failures, 2)
  assert.equal(host.callsOf('notifications.show').length, 2)
  assert.match(JSON.stringify(host.callsOf('notifications.show')), /L2 Bonk it/)
  await tool({ ok: true })
  assert.equal((await snapshot()).counts.working, 1)
})

test('HTTP status alone is activity, explicit tool results still control the streak', async () => {
  const host = await start(mockHost({ results, settings: { notifyOwner: true } }))
  await status()
  await tool({ exitCode: 1 })
  for (const field of ['statusCode', 'status', 'status_code']) {
    for (const code of [429, 503]) await tool({ [field]: code })
  }
  const data = await snapshot()
  assert.equal(data.counts.working, 1)
  assert.equal(data.workers[0].failures, 1)
  assert.equal(data.workers[0].wake, undefined)
  await tool({ statusCode: 429, exitCode: 0 })
  assert.equal((await snapshot()).workers[0].failures, 0)
  assert.deepEqual((await snapshot()).resolved, [])
  assert.equal(host.callsOf('notifications.show').length, 0)
})

test('waiting and blocked pause monitoring without a ping, notification or recovery', async () => {
  const calls: string[] = []
  const host = await start(
    mockHost({ results: localResults, settings: { notifyOwner: true, autoWakeCoordinator: true } }),
    async (_, args) => {
      calls.push(args[0])
      return ps
    }
  )
  await worker.emit('workspace.created', {
    workspaceId: 'work',
    kind: 'worktree',
    path: '/projects/demo',
    branch: 'fix'
  })
  for (const state of ['blocked', 'waiting'] as const) {
    await status({ state, mainAgent: { state, stateStartedAt: Date.now() - 1_800_000 } })
    for (let i = 0; i < 4; i++) await tool({ exitCode: 1 })
    const data = await snapshot()
    assert.deepEqual(data.counts, { working: 0, waiting: 1, L1: 0, L2: 0 })
    assert.equal(data.workers[0].level, 'waiting')
    assert.equal(data.workers[0].wake, undefined)
    const stale = await worker.request('worker.wake', { key: 'term', sessionId: 'session-demo', level: 'L1' })
    assert.equal(stale.kind, 'stale')
  }
  await status()
  assert.equal((await snapshot()).counts.working, 1)
  assert.equal((await snapshot()).workers[0].failures, 0)
  await status({ state: 'waiting' })
  await status({ state: 'done' })
  assert.deepEqual((await snapshot()).resolved, [])
  assert.deepEqual(calls, [])
  assert.equal(host.callsOf('notifications.show').length, 0)
  assert.equal(host.callsOf('agent.listSessions').length, 0)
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

test('live diagnostics stay local and session asks require a safe ID and the user-level helper', () => {
  assert.equal(
    diagnostic({ kind: 'workers', sessionId: null }),
    'orca orchestration worker-list --terminal-state active --json'
  )
  assert.equal(
    diagnostic({ kind: 'live', sessionId: null }),
    'orca worktree ps --since 1d --environment local'
  )
  for (const locale of ['en', 'zh-CN'] as const) {
    for (const sessionId of ['x', 'orca_session_id:demo.1-2', 'a'.repeat(160)]) {
      assert.equal(
        diagnostic({ kind: 'session', sessionId }, locale),
        `python3 ~/.agents/skills/orca-model-routing/scripts/ask_session.py ask "${sessionId}" "${messages[locale].prompt}"`
      )
    }
  }
  for (const sessionId of [null, '', '-flag', 'invalid "id"', 'line\nbreak', '$(demo)', 'a'.repeat(161)]) {
    assert.throws(() => diagnostic({ kind: 'session', sessionId }), /Invalid session ID/)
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
  assert.equal(data.warning, '')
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
  await start(mockHost({ results, settings: { autoWakeCoordinator: false, failureThreshold: 1 } }))
  for (let i = 0; i < 27; i++) {
    await status({ sessionId: `run-${i}` })
    await tool({ exitCode: 1 })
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
  const counts = { working: 0, waiting: 0, L1: 0, L2: 0 }
  assert.equal(statusBar(counts, 'en').text, 'All quiet')
  assert.equal(statusBar(counts, 'zh-CN').text, '暂无任务')
  assert.equal(statusBar(counts, 'en').tone, 'neutral')
  counts.working = 2
  assert.equal(statusBar(counts, 'en').text, '2 on track')
  assert.equal(statusBar(counts, 'zh-CN').text, '2 个任务顺畅干活')
  assert.equal(statusBar(counts, 'zh-CN').tone, 'success')
  counts.working = 1
  counts.waiting = 1
  assert.equal(statusBar(counts, 'en').text, '2 tasks · Waiting:1')
  assert.equal(statusBar(counts, 'zh-CN').text, '2 个任务 · 等你点一下:1')
  assert.equal(statusBar(counts, 'en').tone, 'neutral')
  counts.L1 = 1
  assert.equal(statusBar(counts, 'zh-CN').text, '3 个任务 · L1:1')
  assert.equal(statusBar(counts, 'en').tone, 'warning')
  counts.L2 = 1
  assert.equal(statusBar(counts, 'en').text, '4 tasks · L2:1 · L1:1')
  const bar = statusBar(counts, 'zh-CN')
  assert.equal(bar.tone, 'danger')
  assert.match(bar.tooltip, /4 个任务 = 顺畅干活 1 \+ 等你点一下 1 \+ L1:1 \+ L2:1/)
  assert.match(bar.tooltip, /简单看看.*他有问题，锤他/)
  assert.ok(!bar.tooltip.includes('L3'))
})

test('panel reports auto locale for the bar, notifications and restarts', async () => {
  const host = await start(mockHost({ results, settings: { notifyOwner: true, language: 'auto' } }))
  await worker.request('watchtower.setLocale', { locale: 'zh-CN' })
  await status({ receivedAt: Date.now() - 1_300_000 })
  assert.match(JSON.stringify(host.callsOf('statusBar.update').at(-1)), /1 个任务 · L2:1/)
  assert.match(JSON.stringify(host.callsOf('notifications.show')), /L2 他有问题，锤他 · 调度塔/)
  await worker.deactivate()
  await start(host)
  assert.match(JSON.stringify(host.callsOf('statusBar.update').at(-1)), /1 个任务 · L2:1/)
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
    ['l1', 660000],
    ['l2', 1300000]
  ] as const) {
    await status({ terminalId, paneKey: terminalId, sessionId: terminalId, receivedAt: now - age })
  }
  await status({ ...chat, state: 'waiting' })
  const data = await snapshot()
  assert.deepEqual(
    data.workers.map((w) => w.level),
    ['L2', 'L1', 'waiting', 'working', 'working']
  )
  assert.deepEqual(
    data.workers.slice(-2).map((w) => w.terminalId),
    ['recent', 'old']
  )
  assert.equal(data.workers[2].name, 'repo / feature')
  assert.equal(data.workers[2].tag, '9e5c9f')
  assert.equal(data.workers[2].runtime, 'chat')
  await status({ ...chat, mainAgent: { state: 'working', stateStartedAt: now - 660_000 } })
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

test('reload migrates active L3 records by state and preserves settled L3 history', async () => {
  const now = Date.now()
  const workers = ['working', 'waiting', 'blocked'].map((state) => ({
    terminalId: state,
    sessionId: state,
    paneKey: state,
    workspaceId: null,
    workspaceListId: null,
    level: 'L3',
    state,
    stateStartedAt: now,
    lastActivity: now,
    failures: 0,
    outage: true,
    wake: { count: 1, last: {}, status: { kind: 'pending' } }
  }))
  const resolved = [{ level: 'L3', name: 'Archive', tag: 'old', runtime: 'chat', at: now - 1000 }]
  const host = await start(
    mockHost({
      results,
      settings: { notifyOwner: true },
      storage: { 'tower.v1': { workers, resolved } }
    })
  )
  const data = await snapshot()
  assert.deepEqual(data.counts, { working: 1, waiting: 2, L1: 0, L2: 0 })
  for (const row of data.workers) {
    assert.equal(row.level, row.state === 'working' ? 'working' : 'waiting')
    assert.equal(row.wake, undefined)
  }
  assert.deepEqual(data.resolved, resolved)
  assert.ok(!JSON.stringify(host.data().storage).includes('outage'))
  assert.equal(host.callsOf('notifications.show').length, 0)
  await worker.deactivate()
  await start(host)
  assert.deepEqual((await snapshot()).resolved, resolved)
  assert.deepEqual((await snapshot()).counts, data.counts)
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
  assert.match(JSON.stringify(host.callsOf('statusBar.update').at(-1)), /暂无任务/)
  assert.deepEqual(
    (await snapshot()).resolved.map((r) => r.tag),
    ['former']
  )
  assert.ok(!JSON.stringify(host.data().storage).includes('stale'))
})

test('pane-only sessions require a fresh status after restart and never create phantom recoveries', async () => {
  const host = await start()
  await status({ terminalId: undefined, state: 'blocked' })
  assert.equal((await snapshot()).counts.waiting, 1)
  await worker.deactivate()
  await start(host)
  assert.equal((await snapshot()).workers.length, 0)
  assert.equal((await snapshot()).resolved.length, 0)
  await status({ terminalId: undefined, state: 'working' })
  assert.equal((await snapshot()).counts.working, 1)
})

test('chat liveness checks both thresholds, accepts ISO and seconds, and keeps history out of posts', async () => {
  const host = await start()
  const now = Date.now()
  const sessionId = 'session-demo'
  const updatedAt = now - 15_000
  const recent = {
    sessionId,
    updatedAt,
    title: 'discard',
    agent: 'codex',
    branch: null,
    running: true,
    hostId: 'local',
    workspaceId: 'work',
    createdAt: null,
    messageCount: 1,
    totalTokens: 0
  }
  host.respond('agent.listSessions', { sessions: [recent], truncated: false })
  await status({ receivedAt: now - 605_000, terminalId: undefined })
  const view = await snapshot()
  assert.equal(view.counts.working, 1)
  assert.equal(view.workers[0].lastActivity, updatedAt)
  assert.deepEqual(host.callsOf('agent.listSessions'), [{ limit: 50 }])
  // The Orca mock enforces the current response schema. Exercise alternate
  // producer shapes directly at the liveness boundary.
  const probe = { ...view.workers[0] }
  for (const [value, expected] of [
    [new Date(now - 10_000).toISOString(), now - 10_000],
    [String(Math.floor(now / 1000)), Math.floor(now / 1000) * 1000]
  ] as const) {
    const api = { host: { call: async () => ({ result: { sessions: [{ sessionId, updatedAt: value }] } }) } }
    await refreshActivity(api as unknown as OrcaWorkerApi, [probe])
    assert.equal(probe.lastActivity, expected)
  }
  host.respond('agent.listSessions', { sessions: [{ ...recent, sessionId: 'second' }], truncated: false })
  await status({ terminalId: 'second', sessionId: 'second', paneKey: 'second', receivedAt: now - 1_300_000 })
  assert.equal((await snapshot()).counts.working, 2)
  assert.ok(!JSON.stringify([worker.posts, host.data().storage]).includes('discard'))
})

test('a fresh agent timestamp wins independently of unavailable history, never across sessions', async () => {
  const host = await start()
  const now = Date.now()
  host.respond('agent.listSessions', () => {
    throw new Error('offline')
  })
  host.respond('agents.list', {
    agents: [
      {
        terminalId: 'term',
        sessionId: 'old',
        stateStartedAt: now,
        state: 'working',
        agent: 'codex',
        title: null
      },
      {
        terminalId: 'term',
        sessionId: 'session-demo',
        stateStartedAt: now - 4000,
        state: 'working',
        agent: 'codex',
        title: null
      }
    ]
  })
  await status({ receivedAt: now - 605_000 })
  assert.equal((await snapshot()).workers[0].lastActivity, now - 4000)
  await status({ receivedAt: now - 605_000, sessionId: 'silent', paneKey: 'other', terminalId: 'other' })
  assert.equal((await snapshot()).counts.L1, 1)
  host.respond('agent.listSessions', {
    sessions: [
      null,
      {},
      { sessionId: 'broken', updatedAt: 'invalid' },
      { sessionId: 'broken', updatedAt: now + 86_400_000 }
    ]
  })
  await status({ receivedAt: now - 1_300_000, sessionId: 'broken', paneKey: 'bad', terminalId: 'bad' })
  assert.equal((await snapshot()).counts.L2, 1)
})

const space = {
  id: 'work',
  name: 'demo',
  path: '/projects/demo',
  branch: 'fix',
  kind: 'worktree',
  hostId: 'local'
}
const localResults = { ...results, 'workspace.list': { workspaces: [space], truncated: false } }
const supervised = () => mockHost({ results: localResults, settings: { autoWakeCoordinator: true } })
const tree = {
  worktreeId: 'work',
  path: space.path,
  hostId: 'local',
  bot: 'team bot',
  botOwner: { originChatSessionId: 'chat-demo' }
}
const ps = JSON.stringify({ ok: true, result: { worktrees: [tree] } })
function reply(args: string[]) {
  if (args[1] === 'ps') return ps
  if (args[1] === 'worker-list')
    return JSON.stringify({
      ok: true,
      result: {
        workers: [
          {
            dispatchId: 'ctx_demo',
            host: 'local',
            terminal: 'term',
            terminalState: 'active',
            workspace: 'work'
          }
        ]
      }
    })
  if (args[1] === 'worker-show')
    return JSON.stringify({
      ok: true,
      result: {
        projection: {
          dispatchId: 'ctx_demo',
          host: { kind: 'local' },
          workspace: { id: 'work' },
          stage: { dispatch: 'dispatched', activity: 'quiet' },
          liveness: { verdict: 'live' }
        }
      }
    })
  return ''
}

// Let the non-blocking CLI and the ordered reservation/status writes finish.
async function afterWake() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  return (await snapshot()).workers[0].wake
}

async function demo() {
  await worker.emit('workspace.created', {
    workspaceId: 'work',
    kind: 'worktree',
    path: '/projects/demo',
    branch: 'fix'
  })
  await status({ title: 'discard' })
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
}

test('manual RPC works with automation off, updates the card, and refuses stale or duplicate requests', async () => {
  const calls: string[][] = []
  await start(
    mockHost({ results: localResults, settings: { autoWakeCoordinator: false } }),
    async (_, args) => {
      calls.push(args)
      return reply(args)
    }
  )
  await demo()
  assert.equal((await snapshot()).workers[0].wake?.status.kind, 'auto_wake_disabled')
  assert.equal(calls.length, 0)
  const input = { level: 'L1', key: 'term', sessionId: 'session-demo' } as const
  assert.equal((await worker.request('worker.wake', { ...input, sessionId: 'old' })).kind, 'stale')
  const sent = await worker.request('worker.wake', input)
  assert.deepEqual(sent, { kind: 'sent', bot: 'team bot', manual: true })
  assert.deepEqual((await snapshot()).workers[0].wake?.status, sent)
  assert.equal((await snapshot()).workers[0].wake?.count, 0)
  assert.equal((await worker.request('worker.wake', input)).kind, 'cooldown')
  await tool({ ok: true })
  assert.equal((await worker.request('worker.wake', input)).kind, 'stale')
  assert.deepEqual(
    calls.map((a) => a[1]),
    ['ps', 'worker-list', 'worker-show', 'send']
  )
  const handoff = calls[3]
  assert.equal(handoff[handoff.indexOf('--from') + 1], 'plugin:dispatch-watchtower')
  assert.equal(handoff[handoff.indexOf('--type') + 1], 'handoff')
  assert.equal(handoff[handoff.indexOf('--chat') + 1], 'chat-demo')
  assert.match(handoff.at(-1)!, /worker-show --dispatch ctx_demo/)
  assert.ok(!JSON.stringify(calls).includes('discard'))
})

test('auto wake defaults off even for a supervised dispatch', async () => {
  const calls: string[][] = []
  await start(mockHost({ results: localResults }), async (_, args) => {
    calls.push(args)
    return reply(args)
  })
  await demo()
  assert.equal((await afterWake())?.status.kind, 'auto_wake_disabled')
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
  assert.equal((await afterWake())?.status.kind, 'auto_wake_disabled')
  assert.deepEqual(calls, [])
})

test('alert switches persist independently, publish both values and affect only new levels', async () => {
  const calls: string[] = []
  const host = await start(mockHost({ results: localResults }), async (_, args) => {
    calls.push(args[1])
    return reply(args)
  })
  const off = { autoWakeCoordinator: false, notifyOwner: false }
  assert.deepEqual((await snapshot()).alertSettings, off)
  await demo()
  const enabled = await worker.request('tower.setAlertSetting', { key: 'autoWakeCoordinator', value: true })
  assert.deepEqual(enabled.alertSettings, { ...off, autoWakeCoordinator: true })
  assert.equal(enabled.workers[0].wake?.status.kind, 'not_sent')
  assert.deepEqual(worker.posts.at(-1)?.payload, enabled)
  const both = await worker.request('tower.setAlertSetting', { key: 'notifyOwner', value: true })
  assert.deepEqual(both.alertSettings, { autoWakeCoordinator: true, notifyOwner: true })
  assert.equal(host.data().settings.autoWakeCoordinator, true)
  assert.equal(host.data().settings.notifyOwner, true)
  assert.deepEqual(calls, [])
  assert.equal(host.callsOf('notifications.show').length, 0)
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
  assert.equal((await afterWake())?.status.kind, 'sent')
  assert.deepEqual(calls, ['ps', 'worker-list', 'worker-show', 'send'])
  assert.equal(host.callsOf('notifications.show').length, 1)
  await worker.request('tower.setAlertSetting', { key: 'autoWakeCoordinator', value: false })
  await worker.request('tower.setAlertSetting', { key: 'notifyOwner', value: false })
  await status({ sessionId: 'next' })
  for (let i = 0; i < 4; i++) await tool({ exitCode: 1 })
  assert.equal((await afterWake())?.status.kind, 'auto_wake_disabled')
  assert.equal(calls.length, 4)
  assert.equal(host.callsOf('notifications.show').length, 1)
  assert.equal(host.data().settings.autoWakeCoordinator, false)
  assert.equal(host.data().settings.notifyOwner, false)
})

test('new L1 and L2 alerts use confirmed writes even before any Settings event arrives', async () => {
  const host = mockHost({ results: { ...localResults, 'settings.set': { ok: true } } })
  const sent: string[] = []
  await start(host, async (_, args) => {
    if (args[1] === 'send') sent.push(args[args.indexOf('--subject') + 1])
    return reply(args)
  })
  await worker.request('tower.setAlertSetting', { key: 'autoWakeCoordinator', value: true })
  await demo()
  assert.equal((await afterWake())?.status.kind, 'sent')
  await worker.request('tower.setAlertSetting', { key: 'notifyOwner', value: true })
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
  assert.equal((await afterWake())?.status.kind, 'sent')
  assert.deepEqual(sent, ['[Watchtower L1] Quick look: demo', '[Watchtower L2] Bonk it: demo'])
  assert.equal(host.callsOf('notifications.show').length, 1)
})

test('Settings edits publish immediately and saved switches survive a worker restart', async () => {
  let settings!: OrcaWorkerApi['settings']
  const host = mockHost({ results })
  worker = await mountWorker(
    {
      ...main,
      default: (orca) => {
        settings = orca.settings
        return main.default(orca, async () => '')
      }
    },
    { host }
  )
  mounted = true
  await worker.request('tower.setAlertSetting', { key: 'notifyOwner', value: true })
  await settings.set('autoWakeCoordinator', true)
  await settings.set('notifyOwner', false)
  const changed = await snapshot()
  assert.deepEqual(changed.alertSettings, { autoWakeCoordinator: true, notifyOwner: false })
  assert.equal(worker.posts.at(-1)?.event, 'tower.changed')
  assert.deepEqual(worker.posts.at(-1)?.payload, changed)
  await worker.deactivate()
  await start(host)
  assert.deepEqual((await snapshot()).alertSettings, changed.alertSettings)
})

test('the alert request rejects unrelated keys, missing inputs and non-booleans before writing', async () => {
  const host = await start()
  for (const input of [
    undefined,
    null,
    { key: 'language', value: true },
    { key: 'notifyOwner', value: 1 },
    { key: 'autoWakeCoordinator', value: 'false' },
    { key: 'autoWakeCoordinator' }
  ]) {
    await assert.rejects(worker.request('tower.setAlertSetting', input as never), /Invalid alert setting/)
  }
  assert.deepEqual(host.callsOf('settings.set'), [])
  assert.deepEqual((await snapshot()).alertSettings, { autoWakeCoordinator: false, notifyOwner: false })
})

test('a rejected write leaves the runtime unchanged and the event queue usable', async () => {
  const host = await start(mockHost({ results: { ...results, 'settings.set': hostError('unavailable') } }))
  await assert.rejects(worker.request('tower.setAlertSetting', { key: 'notifyOwner', value: true }))
  await status()
  for (let i = 0; i < 4; i++) await tool({ exitCode: 1 })
  const data = await snapshot()
  assert.equal(data.alertSettings.notifyOwner, false)
  assert.equal(data.counts.L2, 1)
  assert.equal(host.callsOf('notifications.show').length, 0)
})

test('disabling auto-wake cancels a pending native check before delivery', async () => {
  let finish!: (result: string) => void
  const projection = new Promise<string>((resolve) => {
    finish = resolve
  })
  const calls: string[] = []
  await start(supervised(), async (_, args) => {
    calls.push(args[1])
    return args[1] === 'worker-show' ? projection : reply(args)
  })
  await demo()
  assert.equal((await afterWake())?.status.kind, 'pending')
  await worker.request('tower.setAlertSetting', { key: 'autoWakeCoordinator', value: false })
  finish(reply(['orchestration', 'worker-show']))
  assert.equal((await afterWake())?.status.kind, 'stale')
  assert.deepEqual(calls, ['ps', 'worker-list', 'worker-show'])
})

test('a workspace creation event without a verified host cannot initiate discovery', async () => {
  const calls: string[][] = []
  await start(mockHost({ results, settings: { autoWakeCoordinator: true } }), async (_, args) => {
    calls.push(args)
    return reply(args)
  })
  await demo()
  assert.equal((await afterWake())?.status.kind, 'unmatched_workspace')
  assert.deepEqual(calls, [])
})

test('only new levels ping, and recovery resets the budget without bypassing cooldown', async () => {
  const sent: string[] = []
  await start(supervised(), async (_, args) => {
    if (args[1] === 'send') sent.push(args[args.indexOf('--subject') + 1])
    return reply(args)
  })
  await demo()
  assert.equal((await afterWake())?.count, 1)
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
  assert.equal((await afterWake())?.count, 2)
  assert.deepEqual(sent, ['[Watchtower L1] Quick look: demo', '[Watchtower L2] Bonk it: demo'])
  await tool({ ok: true })
  assert.equal((await snapshot()).workers[0].wake, undefined)
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
  const flicker = await afterWake()
  assert.equal(flicker?.count, 0)
  assert.equal(flicker?.status.kind, 'cooldown')
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
  assert.equal((await afterWake())?.status.kind, 'cooldown')
  assert.equal(sent.length, 2)

  await status({ sessionId: 'next' })
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
  assert.equal((await afterWake())?.count, 1)
  assert.equal(sent.length, 3)
  await status({ sessionId: 'next', terminalId: 'replacement' })
  await tool({ exitCode: 1 }, 'replacement')
  await tool({ exitCode: 1 }, 'replacement')
  assert.equal((await afterWake())?.count, 1)
  assert.equal(sent.length, 4)
})

test('manual cooldown survives recovery and a restart on the same session', async () => {
  const calls: string[] = []
  const run = async (_file: string, args: string[]) => {
    calls.push(args[1])
    return reply(args)
  }
  const host = await start(mockHost({ results: localResults }), run)
  await demo()
  const input = { key: 'term', sessionId: 'session-demo', level: 'L1' } as const
  assert.equal((await worker.request('worker.wake', input)).kind, 'sent')
  await tool({ ok: true })
  await worker.deactivate()
  await start(host, run)
  await status()
  await tool({ exitCode: 1 })
  await tool({ exitCode: 1 })
  assert.equal((await worker.request('worker.wake', input)).kind, 'cooldown')
  assert.equal(calls.filter((c) => c === 'send').length, 1)
})

test('quota RPC reuses the cached probe until explicitly refreshed', async () => {
  let calls = 0
  await start(mockHost({ results }), async () => {
    calls++
    return JSON.stringify({
      channels: [{ agent: 'codex', ok: true, windows: [{ name: 'week', leftPercent: 43 }] }]
    })
  })
  assert.equal((await worker.request('quota.get')).state, 'ok')
  await worker.request('quota.get')
  await worker.request('quota.refresh')
  assert.equal(calls, 2)
})

test('a late discovery cannot send or resurrect a resolved incident', async () => {
  let finish!: (listing: string) => void
  const discovery = new Promise<string>((resolve) => {
    finish = resolve
  })
  const calls: string[] = []
  await start(supervised(), async (_, args) => {
    calls.push(args[0])
    return discovery
  })
  await demo()
  assert.equal((await snapshot()).workers[0].wake?.status.kind, 'pending')
  await tool({ ok: true })
  finish(ps)
  await worker.request('tower.clearResolved')
  assert.deepEqual(calls, ['worktree'])
  assert.equal((await snapshot()).workers[0].wake, undefined)
})

test('a prompt cancels a pending ping and settles only the preceding alert', async () => {
  let finish!: (listing: string) => void
  const discovery = new Promise<string>((resolve) => {
    finish = resolve
  })
  const calls: string[] = []
  await start(supervised(), async (_, args) => {
    calls.push(args[0])
    return discovery
  })
  await demo()
  assert.equal((await snapshot()).workers[0].wake?.status.kind, 'pending')
  await status({ state: 'blocked' })
  finish(ps)
  await status()
  const data = await snapshot()
  assert.deepEqual(
    data.resolved.map((row) => row.level),
    ['L1']
  )
  assert.equal(data.workers[0].wake, undefined)
  assert.deepEqual(calls, ['worktree'])
})

test('a manual request never contacts a bot home even with an owner-shaped prompt', async () => {
  const calls: string[] = []
  await start(
    mockHost({ results: localResults, settings: { autoWakeCoordinator: false } }),
    async (_, args) => {
      calls.push(args[0])
      return JSON.stringify({
        ok: true,
        result: { worktrees: [{ ...tree, botHome: true, preview: 'under bot other' }] }
      })
    }
  )
  await demo()
  const input = { key: 'term', sessionId: 'session-demo', level: 'L1' } as const
  assert.deepEqual(await worker.request('worker.wake', input), { kind: 'home_of_bot' })
  assert.equal((await snapshot()).workers[0].wake?.status.kind, 'home_of_bot')
  assert.deepEqual(calls, ['worktree'])
})

test('restarting during a pane-only alert does not replay it or spend another automatic wake', async () => {
  const sent: string[] = []
  const run = async (_file: string, args: string[]) => {
    if (args[1] === 'send') sent.push(args[args.indexOf('--subject') + 1])
    return reply(args)
  }
  const host = await start(supervised(), run)
  const chat = {
    terminalId: undefined,
    paneKey: 'structured-agent-session-demo',
    mainAgent: { state: 'working' as const, stateStartedAt: Date.now() - 1_300_000 }
  }
  await status(chat)
  await afterWake()
  assert.equal(sent.length, 1)
  await worker.deactivate()
  await start(host, run)
  assert.deepEqual((await snapshot()).workers, [])
  await status(chat)
  await worker.request('tower.clearResolved')
  assert.equal((await snapshot()).workers[0].wake?.count, 1)
  assert.equal(sent.length, 1)
  await status({ ...chat, state: 'done' })
  assert.equal((await snapshot()).resolved.length, 1)
})
