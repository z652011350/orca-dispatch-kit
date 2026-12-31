import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import { defaultRouting, type RoutingConfig } from './routing-schema'
import { taskTarget, type Diagnostic, type Snapshot, type WorkerView } from './protocol'

let view: TestPanel | undefined
afterEach(() => {
  const current = view
  view = undefined
  current?.unmount()
  assert.deepEqual(current?.errors, [])
  assert.deepEqual(current?.warnings, [])
  assert.deepEqual(current?.refusals, [])
})
const empty: Snapshot = {
  workers: [],
  resolved: [],
  limits: { failures: 2, idleMs: 600000 },
  alertSettings: { autoWakeCoordinator: false, notifyOwner: false },
  counts: { working: 0, waiting: 0, L1: 0, L2: 0 },
  warning: ''
}

function buildTask(): WorkerView {
  const now = Date.now()
  return {
    name: 'Build',
    tag: 'past',
    runtime: 'terminal',
    trigger: 'failures',
    terminalId: 'term',
    paneKey: 'pane',
    sessionId: 'past',
    workspaceId: null,
    workspaceListId: null,
    state: 'working',
    level: 'L1',
    failures: 2,
    stateStartedAt: now,
    lastActivity: now
  }
}

test('Live switches send independent boolean requests and follow language and Settings changes', async () => {
  let current = empty
  const writes: unknown[] = []
  const host = mockHost({
    settings: { language: 'en' },
    requests: {
      'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
      'tower.snapshot': empty,
      'tower.setAlertSetting': (input) => {
        writes.push(input)
        current = { ...current, alertSettings: { ...current.alertSettings, [input.key]: input.value } }
        return current
      },
      'sessions.list': { sessions: [], truncated: false }
    }
  })
  view = await mount(panel, { host })
  const wake = view.find({ type: 'Button', text: 'Auto-wake · Off' })
  assert.ok(wake)
  assert.equal(wake.props.variant, 'outline')
  assert.match(String(wake.props.tooltip), /L1\/L2.*supervised local workers.*worker-show/)
  assert.match(String(view.find({ text: 'L2 Notify · Off' })?.props.tooltip), /desktop notification/)
  await view.press(wake)
  assert.equal(view.find({ text: 'Auto-wake · On' })?.props.variant, 'solid')
  await view.press({ text: 'L2 Notify · Off' })
  assert.ok(view.find({ text: 'L2 Notify · On' }))
  assert.deepEqual(host.callsOf('settings.set'), [])
  await view.press({ text: '中 / EN' })
  assert.match(String(view.find({ text: '自动唤醒 · 开' })?.props.tooltip), /本机受管.*L1\/L2.*worker-show/)
  await view.press({ text: '自动唤醒 · 开' })
  await view.press({ text: 'L2 提醒 · 开' })
  assert.ok(view.find({ text: '自动唤醒 · 关' }))
  assert.ok(view.find({ text: 'L2 提醒 · 关' }))
  await view.select({ label: '视图' }, 'sessions')
  assert.equal(view.find({ text: /自动唤醒/ }), null)
  await view.post('tower.changed', { ...empty, alertSettings: { autoWakeCoordinator: false, notifyOwner: true } })
  await view.select({ label: '视图' }, 'live')
  assert.ok(view.find({ text: '自动唤醒 · 关' }))
  assert.ok(view.find({ text: 'L2 提醒 · 开' }))
  assert.deepEqual(writes, [
    { key: 'autoWakeCoordinator', value: true },
    { key: 'notifyOwner', value: true },
    { key: 'autoWakeCoordinator', value: false },
    { key: 'notifyOwner', value: false }
  ])
})

test('a late toggle response cannot overwrite a newer Settings push', async () => {
  const newer = { ...empty, alertSettings: { autoWakeCoordinator: true, notifyOwner: true } }
  let push: Promise<void> | undefined
  view = await mount(panel, {
    host: mockHost({
      settings: { language: 'en' },
      requests: {
        'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
        'tower.snapshot': empty,
        'tower.setAlertSetting': () => {
          // Both test actions settle only once the request has returned.
          push = view!.post('tower.changed', newer)
          return { ...empty, alertSettings: { autoWakeCoordinator: true, notifyOwner: false } }
        }
      }
    })
  })
  await view.press({ text: 'Auto-wake · Off' })
  await push
  assert.ok(view.find({ text: 'Auto-wake · On' }))
  assert.ok(view.find({ text: 'L2 Notify · On' }))
})

test('a failed switch keeps its confirmed state and offers a localized retry', async () => {
  let failed = true
  view = await mount(panel, {
    host: mockHost({
      settings: { language: 'en' },
      requests: {
        'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
        'tower.snapshot': empty,
        'tower.setAlertSetting': () => {
          if (failed) throw hostError('unavailable')
          return { ...empty, alertSettings: { autoWakeCoordinator: true, notifyOwner: false } }
        }
      }
    })
  })
  await view.press({ text: 'Auto-wake · Off' })
  assert.ok(view.find({ text: /Could not save Auto-wake/ }))
  assert.ok(view.find({ text: 'Auto-wake · Off' }))
  await view.press({ text: '中 / EN' })
  assert.ok(view.find({ text: /无法保存“自动唤醒”/ }))
  failed = false
  await view.press({ text: '自动唤醒 · 关' })
  assert.ok(view.find({ text: '自动唤醒 · 开' }))
  assert.equal(view.find({ text: /无法保存/ }), null)
})

test('live push, one-click diagnostic requests and manual copy fallback', async () => {
  const requests: Diagnostic[] = []
  const host = mockHost({
    requests: {
      'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
      'tower.snapshot': empty,
      'watchtower.setLocale': ({ locale }) => ({ locale }),
      'worker.wake': () => ({ kind: 'sent', bot: 'team bot', manual: true }),
      'diagnostic.copy': (input) => {
        requests.push(input)
        return { copied: input.kind === 'workers', command: 'read-only diagnostic' }
      }
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ label: 'No active workers' }))
  await view.post('tower.changed', {
    ...empty,
    workers: [buildTask()],
    counts: { ...empty.counts, L1: 1 }
  })
  assert.ok(view.find({ text: 'Build' }))
  assert.ok(view.find({ text: '2 consecutive tool failures' }))
  assert.equal(view.find({ label: 'L1 Quick look · Watching' })?.props.tone, 'warning')
  assert.equal(view.find({ type: 'Text', text: 'L1:1' })?.props.tone, 'warning')
  assert.equal(view.find({ type: 'Text', text: 'L2:0' })?.props.tone, 'neutral')
  await view.press({ text: 'Ping coordinator' })
  assert.match(JSON.stringify(host.callsOf('plugin.request')), /worker\.wake/)
  await view.press({ text: 'Copy task list' })
  assert.ok(view.find({ text: 'Copied' }))
  assert.equal(view.find({ text: 'Copy ask cmd' }), null)
  await view.press({ text: 'Copy live check' })
  assert.deepEqual(requests, [
    { kind: 'workers', sessionId: null },
    { kind: 'live', sessionId: null }
  ])
  assert.equal(view.find({ type: 'CodeView' })?.props.code, 'read-only diagnostic')
  assert.ok(!JSON.stringify(host.callsOf('plugin.request')).includes('worker.open'))
  const pressable = view.find({ type: 'ListItem', text: /Build/ })
  assert.ok(pressable && !pressable.text.includes('Ping coordinator') && !pressable.text.includes('Copy'))
  await view.press({ text: '中 / EN' })
  assert.ok(view.find({ text: '复制实时状态' }))
  assert.equal(view.find({ type: 'CodeView' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('manual L1 and L2 pings work with automation off and explain skipped dispatches in both languages', async () => {
  const calls: unknown[] = []
  const data = (skipped: boolean): Snapshot => ({
    ...empty,
    counts: { ...empty.counts, L1: 1, L2: 1 },
    workers: [
      {
        ...buildTask(),
        wake: { count: 0, last: {}, status: { kind: skipped ? 'no_dispatch' : 'auto_wake_disabled' } }
      },
      {
        ...buildTask(),
        level: 'L2',
        trigger: 'idle',
        failures: 0,
        terminalId: 'review',
        paneKey: 'review',
        sessionId: 'review-session',
        lastActivity: Date.now() - 1_300_000,
        wake: { count: 0, last: {}, status: { kind: skipped ? 'live_active' : 'auto_wake_disabled' } }
      }
    ]
  })
  view = await mount(panel, {
    host: mockHost({
      settings: { language: 'zh-CN', autoWakeCoordinator: false },
      requests: {
        'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
        'tower.snapshot': data(false),
        'worker.wake': (input) => {
          calls.push(input)
          return { kind: input.level === 'L1' ? 'no_dispatch' : 'live_active' }
        }
      }
    })
  })
  assert.equal(calls.length, 0)
  await view.press({ text: '喊总控看看' })
  await view.press({ text: '叫总控来锤' })
  assert.deepEqual(calls, [
    { key: 'term', sessionId: 'past', level: 'L1' },
    { key: 'review', sessionId: 'review-session', level: 'L2' }
  ])
  await view.post('tower.changed', data(true))
  assert.ok(view.find({ text: '非受管派工任务，跳过唤醒。' }))
  assert.ok(view.find({ text: 'Orca 原生复核显示仍在活动，跳过唤醒。' }))
  await view.press({ text: '中 / EN' })
  assert.ok(view.find({ text: 'Not a supervised dispatch; skipping ping.' }))
  assert.ok(view.find({ text: 'Orca reports live activity; skipping ping.' }))
  assert.ok(view.find({ text: 'Ping coordinator' }))
  assert.ok(view.find({ text: 'Bonk via coordinator' }))
})

test('manual wake errors expire on fresh status, escalation or removal of the worker', async () => {
  const task = buildTask()
  const initial = { ...empty, workers: [task], counts: { ...empty.counts, L1: 1 } }
  const sent = { count: 1, last: {}, status: { kind: 'sent', bot: 'team bot', manual: false } } as const
  let stale = false
  view = await mount(panel, {
    host: mockHost({
      settings: { language: 'en' },
      requests: {
        'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
        'tower.snapshot': initial,
        'worker.wake': () => {
          if (stale) return { kind: 'stale' }
          throw hostError('unavailable')
        }
      }
    })
  })
  const button = { text: 'Ping coordinator' }
  const failed = { type: 'Text', text: /Could not confirm the ping/ }
  const changed = { type: 'Text', text: /Task changed/ }
  const delivered = { text: 'Auto-pinged team bot (1/2)' }
  await view.press(button)
  assert.ok(view.find(failed))
  await view.post('tower.changed', { ...initial, workers: [{ ...task, wake: sent }] })
  assert.ok(view.find(delivered))
  assert.equal(view.find(failed), null)

  stale = true
  await view.press(button)
  assert.ok(view.find(changed))
  await view.post('tower.changed', {
    ...empty,
    counts: { ...empty.counts, L2: 1 },
    workers: [{ ...task, level: 'L2', failures: 4, wake: sent }]
  })
  assert.ok(view.find(delivered))
  assert.equal(view.find(changed), null)
  await view.post('tower.changed', initial)
  assert.equal(view.find(changed), null)

  await view.press(button)
  assert.ok(view.find(changed))
  await view.post('tower.changed', empty)
  await view.post('tower.changed', initial)
  assert.equal(view.find(changed), null)
})

test('sessions tab loads on demand and filters by title, agent, branch or ID', async () => {
  const host = mockHost({
    requests: {
      'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
      'tower.snapshot': empty,
      'watchtower.setLocale': ({ locale }) => ({ locale }),
      'sessions.list': {
        truncated: false,
        sessions: [
          {
            sessionId: 'past-a',
            title: 'Review plan',
            agent: 'codex',
            branch: 'main',
            updatedAt: 1,
            running: false
          },
          {
            sessionId: 'past-b',
            title: '验证验收条件',
            agent: 'pi',
            branch: null,
            updatedAt: 2,
            running: true
          }
        ]
      }
    }
  })
  view = await mount(panel, { host })
  assert.ok(!JSON.stringify(host.callsOf('plugin.request')).includes('sessions.list'))
  await view.select({ label: 'View' }, 'sessions')
  assert.ok(view.find({ text: 'Review plan' }))
  for (const filter of ['验收', 'PI', 'past-b']) {
    await view.type({ label: 'Filter sessions' }, filter, { replace: true })
    assert.ok(view.find({ text: '验证验收条件' }))
    assert.equal(view.find({ text: 'Review plan' }), null)
  }
  await view.type({ label: 'Filter sessions' }, 'main', { replace: true })
  assert.ok(view.find({ text: 'Review plan' }))
  await view.type({ label: 'Filter sessions' }, 'unknown', { replace: true })
  assert.ok(view.find({ label: 'No matching sessions' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('session asks use only valid IDs and keep feedback on the selected history row', async () => {
  const task = buildTask()
  const requests: Diagnostic[] = []
  const host = mockHost({
    settings: { language: 'en' },
    requests: {
      'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
      'tower.snapshot': { ...empty, workers: [task], counts: { ...empty.counts, L1: 1 } },
      'sessions.list': {
        truncated: false,
        sessions: ['past', 'other', '-unsafe', 'bad id', 'x'.repeat(161)].map((sessionId) => ({
          sessionId,
          title: sessionId,
          agent: 'codex',
          branch: null,
          updatedAt: 1,
          running: false
        }))
      },
      'diagnostic.copy': (input) => {
        requests.push(input)
        return { copied: input.sessionId === 'other', command: 'ask ' + input.sessionId }
      }
    }
  })
  view = await mount(panel, { host })
  await view.select({ label: 'View' }, 'sessions')
  const buttons = view.findAll({ type: 'Button', text: 'Copy ask cmd' })
  assert.equal(buttons.length, 2)
  assert.equal(view.find({ text: 'Copy live check' }), null)
  await view.press(buttons[0])
  assert.equal(view.find({ type: 'CodeView' })?.props.code, 'ask past')
  assert.ok(view.find({ text: 'Select and copy the text below' }))
  await view.select({ label: 'View' }, 'live')
  assert.equal(view.find({ type: 'CodeView' }), null)
  await view.select({ label: 'View' }, 'sessions')
  await view.type({ label: 'Filter sessions' }, 'other', { replace: true })
  assert.equal(view.find({ type: 'CodeView' }), null)
  await view.press({ text: 'Copy ask cmd' })
  assert.ok(view.find({ text: 'Copied' }))
  await view.press({ text: '中 / EN' })
  assert.equal(view.find({ text: '已复制' }), null)
  await view.type({ label: '筛选会话' }, 'past', { replace: true })
  await view.press({ text: '复制追问命令' })
  assert.ok(view.find({ text: '请选中并复制下方文本' }))
  await view.press({ text: '中 / EN' })
  assert.equal(view.find({ type: 'CodeView' }), null)
  assert.deepEqual(requests, [
    { kind: 'session', sessionId: 'past' },
    { kind: 'session', sessionId: 'other' },
    { kind: 'session', sessionId: 'past' }
  ])
})

test('unavailable session history leaves monitoring accessible', async () => {
  view = await mount(panel, {
    host: mockHost({
      requests: {
        'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
        'tower.snapshot': empty,
        'watchtower.setLocale': ({ locale }) => ({ locale }),
        'sessions.list': () => {
          throw hostError('unavailable')
        }
      }
    })
  })
  await view.select({ label: 'View' }, 'sessions')
  assert.ok(view.find({ type: 'Callout' }))
  await view.select({ label: 'View' }, 'live')
  assert.ok(view.find({ label: 'No active workers' }))
  assert.deepEqual(view.errors, [])
})

test('native Chinese, compact worker labels, stage filters and muted recovered history', async () => {
  const now = Date.now()
  const id = '9e5c9f00-0000-4000-8000-000000000000'
  const base = {
    terminalId: null,
    sessionId: id,
    paneKey: 'structured-agent-session-' + id,
    state: 'working',
    stateStartedAt: now,
    workspaceId: null,
    workspaceListId: null,
    failures: 2,
    lastActivity: now,
    runtime: 'chat',
    tag: '9e5c9f',
    name: 'demo / build',
    level: 'L1',
    trigger: 'failures',
    wake: { count: 1, last: {}, status: { kind: 'sent', bot: 'team bot', manual: false } }
  } as const
  const data: Snapshot = {
    ...empty,
    workers: [
      base,
      {
        ...base,
        sessionId: 'other',
        paneKey: 'other',
        name: 'demo / review',
        runtime: 'terminal',
        level: 'working',
        tag: 'other',
        failures: 0
      }
    ],
    counts: { ...empty.counts, working: 1, L1: 1 },
    resolved: [{ level: 'L3', name: 'demo / archive', tag: 'old', at: now, runtime: 'terminal' }]
  }
  const host = mockHost({
    settings: { language: 'auto' },
    requests: {
      'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
      'tower.snapshot': data,
      'watchtower.setLocale': ({ locale }) => ({ locale }),
      'tower.clearResolved': { ...data, resolved: [] }
    }
  })
  view = await mount(panel, { host, locale: 'zh-TW' })
  assert.match(JSON.stringify(host.callsOf('plugin.request')), /zh-CN/)
  assert.ok(view.find({ text: '当前任务 2' }))
  assert.ok(view.find({ label: 'L1 简单看看 · 提醒中' }))
  assert.ok(view.find({ text: '已自动叫醒 team bot（第 1/2 次）' }))
  assert.ok(view.find({ text: '喊总控看看' }))
  assert.ok(view.find({ text: '工具连续失败 2 次' }))
  assert.ok(view.find({ text: /连续失败 4 次或静默 20 分钟/ }))
  assert.equal(view.find({ text: 'demo / build' })?.props.truncate, true)
  assert.ok(view.find({ text: '#9e5c9f' }))
  assert.ok(view.find({ type: 'RelativeTime' }))
  assert.ok(!JSON.stringify(view.tree()).includes('structured-agent-session-'))
  assert.equal(view.findAll({ type: 'Callout' }).length, 1)
  assert.equal(view.findAll({ type: 'ListItem' }).length, 6)
  await view.press({ type: 'ListItem', text: /简单看看/ })
  assert.equal(view.find({ text: 'demo / review' }), null)
  await view.press({ type: 'ListItem', text: /简单看看/ })
  assert.ok(view.find({ text: 'demo / review' }))
  assert.equal(view.find({ type: 'Text', text: /demo \/ archive/ }), null)
  await view.toggle({ type: 'Collapsible', label: /已摆平的提醒/ })
  assert.ok(view.find({ type: 'Text', text: /demo \/ archive/ }))
  assert.equal(view.find({ type: 'Badge', text: '已摆平 · L3' })?.props.tone, 'neutral')
  await view.press({ text: '中 / EN' })
  assert.equal(view.find({ type: 'Badge', text: 'Settled · L3' })?.props.tone, 'neutral')
  await view.press({ text: '中 / EN' })
  await view.press({ text: '清空已摆平的提醒' })
  assert.equal(view.find({ type: 'Text', text: /demo \/ archive/ }), null)
  await view.press({ text: '中 / EN' })
  assert.equal(host.data().settings.language, 'en')
  assert.ok(view.find({ text: '2 tasks' }))
  assert.ok(view.find({ text: '2 consecutive tool failures' }))
  assert.equal(view.find({ type: 'RelativeTime' }), null)
  await view.post('tower.changed', {
    ...empty,
    workers: [
      { ...base, level: 'L2', trigger: 'idle', lastActivity: now - 1_300_000 },
      {
        ...base,
        level: 'waiting',
        paneKey: 'release',
        sessionId: 'release',
        state: 'waiting',
        trigger: 'human'
      }
    ],
    counts: { ...empty.counts, L2: 1, waiting: 1 }
  })
  assert.equal(view.find({ label: 'L2 Bonk it · Escalated' })?.props.tone, 'danger')
  assert.equal(view.find({ type: 'Callout', label: 'Waiting on you' })?.props.tone, 'neutral')
  assert.ok(view.find({ text: 'Bonk via coordinator' }))
  assert.equal(view.find({ text: 'Ping coordinator' }), null)
  await view.press({ type: 'ListItem', text: /Waiting on you/ })
  assert.equal(view.find({ text: 'Bonk via coordinator' }), null)
  assert.equal(view.find({ text: /Auto-pinged/ }), null)
  assert.ok(view.find({ text: /approval or reply/ }))
  assert.ok(view.find({ text: 'Copy task list' }))
  assert.ok(view.find({ text: 'Copy live check' }))
  await view.press({ type: 'ListItem', text: /Waiting on you/ })
  await view.press({ text: '中 / EN' })
  assert.equal(host.data().settings.language, 'zh-CN')
  assert.ok(view.find({ label: 'L2 他有问题，锤他 · 提醒中' }))
  assert.equal(view.find({ type: 'Callout', label: '等你点一下' })?.props.tone, 'neutral')
  assert.ok(view.find({ text: '叫总控来锤' }))
  await view.toggle({ type: 'Collapsible', label: '升级说明' })
  assert.ok(view.find({ type: 'Text', text: /L3 熔断由总控或工作流.*两轮.*Needs you/ }))
  assert.ok(!JSON.stringify(view.tree()).includes('活跃中'))
})

test('routing edits both routes, tiers and enabled status, preserves drafts, copies and resets', async () => {
  const initial = {
    config: defaultRouting(),
    saved: false,
    mirrored: true,
    path: '~/.config/orca-dispatch-kit/routing.json',
    models: ['demo/model-a']
  }
  const saves: RoutingConfig[] = []
  const host = mockHost({
    settings: { language: 'en' },
    requests: {
      'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
      'tower.snapshot': empty,
      'watchtower.getRouting': initial,
      'watchtower.saveRouting': ({ config }) => {
        saves.push(config)
        return { ...initial, config, saved: true }
      },
      'watchtower.resetRouting': { ...initial, saved: true },
      'watchtower.copyRouting': { copied: false, command: 'summary' }
    }
  })
  view = await mount(panel, { host })
  assert.ok(!JSON.stringify(host.calls).includes('watchtower.getRouting'))
  await view.select({ label: 'View' }, 'routing')
  assert.equal(view.findAll({ type: 'Button', text: /^Edit S/ }).length, 5)
  assert.match(JSON.stringify(view.tree()), /orca-dispatch-kit\/routing.json/)
  await view.press({ text: 'Edit S2' })
  await view.select({ label: 'Primary · Agent' }, 'pi')
  await view.select({ label: 'Primary · Local Pi models' }, 'demo/model-a')
  await view.select({ label: 'Primary · Effort' }, 'ultra')
  await view.select({ label: 'Fallback · Agent' }, 'claude')
  await view.type({ label: 'Fallback · Model' }, 'manual-id')
  await view.toggle({ type: 'Switch', label: 'Enabled' })
  await view.toggle({ type: 'Checkbox', label: 'T0' })
  await view.type({ label: 'Notes' }, 'review')
  await view.select({ label: 'View' }, 'live')
  await view.select({ label: 'View' }, 'routing')
  await view.press({ text: 'Save' })
  assert.deepEqual(saves[0].slots.S2, {
    enabled: false,
    tiers: ['T0', 'T1', 'T2', 'T3'],
    primary: { agent: 'pi', model: 'demo/model-a', effort: 'ultra' },
    fallback: { agent: 'claude', model: 'manual-id', effort: 'high' },
    notes: 'review'
  })
  await view.press({ text: 'Copy summary' })
  assert.match(String(view.find({ type: 'CodeView' })?.props.code), /S2 Heavy Engineering.*demo\/model-a/)
  await view.press({ text: 'Reset' })
  assert.equal(view.valueOf({ label: 'Primary · Agent' }), 'pi')
  await view.press({ text: 'Reset all' })
  assert.equal(view.valueOf({ label: 'Primary · Agent' }), 'codex')
})

test('routing conflict retains the draft and reload requires explicit confirmation', async () => {
  const host = mockHost({
    settings: { language: 'zh-CN' },
    requests: {
      'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
      'tower.snapshot': empty,
      'watchtower.getRouting': {
        config: defaultRouting(),
        saved: true,
        mirrored: true,
        path: 'routing.json',
        models: []
      },
      'watchtower.saveRouting': () => {
        throw hostError('conflict')
      }
    }
  })
  view = await mount(panel, { host })
  await view.select({ label: '视图' }, 'routing')
  await view.press({ text: '编辑 S3' })
  await view.type({ label: '备注' }, '草稿')
  await view.press({ text: '保存' })
  assert.ok(view.find({ type: 'Text', text: /本地文件已变更/ }))
  assert.equal(view.valueOf({ label: '备注' }), '草稿')
  await view.press({ label: '重新读取路由文件' })
  await view.press({ text: '取消' })
  assert.equal(view.valueOf({ label: '备注' }), '草稿')
  await view.press({ label: '重新读取路由文件' })
  await view.press({ text: '重新加载' })
  assert.equal(view.valueOf({ label: '备注' }), '')
})

test('a Live update rechecks a 30-second-old quota error without waiting five minutes', async () => {
  let calls = 0
  view = await mount(panel, {
    host: mockHost({
      settings: { language: 'en' },
      requests: {
        'tower.snapshot': empty,
        'quota.get': () =>
          calls++ === 0
            ? { state: 'error', checkedAt: Date.now() - 31_000, providers: [] }
            : { state: 'ok', checkedAt: Date.now(), providers: [] }
      }
    })
  })
  assert.ok(view.find({ text: /Quota check failed/ }))
  await view.post('tower.changed', empty)
  assert.equal(calls, 2)
  assert.equal(view.find({ text: /Quota check failed/ }), null)
})

test('quota stays quiet at 15%, highlights low windows and shows a single Live warning on errors', async () => {
  const usage = (left: number) => ({
    state: 'ok' as const,
    checkedAt: Date.now(),
    providers: [
      {
        name: 'Codex' as const,
        ok: true,
        windows: [
          { group: '' as const, span: 'week', left },
          { group: '' as const, span: '5h', left }
        ]
      }
    ]
  })
  let current: import('./protocol').Quota = usage(15)
  let refreshes = 0
  const host = mockHost({
    settings: { language: 'en' },
    requests: {
      'tower.snapshot': empty,
      'quota.get': () => current,
      'quota.refresh': () => {
        current = refreshes++ ? { state: 'error', checkedAt: Date.now(), providers: [] } : usage(14.9)
        return current
      },
      'watchtower.getRouting': {
        config: defaultRouting(),
        saved: false,
        mirrored: true,
        path: 'routing.json',
        models: []
      }
    }
  })
  view = await mount(panel, { host })
  assert.equal(view.findAll({ type: 'Callout' }).length, 0)
  await view.select({ label: 'View' }, 'routing')
  assert.ok(view.find({ text: 'Quota left' }))
  assert.ok(view.find({ text: 'Checked' }))
  assert.equal(view.find({ type: 'Badge', text: 'Weekly 15%' })?.props.tone, 'neutral')
  await view.press({ text: 'Refresh' })
  assert.equal(view.find({ type: 'Badge', text: '5h 14.9%' })?.props.tone, 'warning')
  await view.select({ label: 'View' }, 'live')
  assert.equal(view.findAll({ type: 'Callout' }).length, 1)
  assert.ok(view.find({ text: /Below 15% quota/ }))
  await view.select({ label: 'View' }, 'routing')
  await view.press({ text: 'Refresh' })
  await view.select({ label: 'View' }, 'live')
  assert.equal(view.findAll({ type: 'Callout' }).length, 1)
  assert.ok(view.find({ text: /Quota check failed/ }))
  assert.equal(refreshes, 2)
})

test('the whole Live row opens the exact pane, including identical labels and short IDs', async () => {
  const first = {
    ...buildTask(), level: 'working' as const, failures: 0, runtime: 'chat',
    workspaceId: 'repo::work', terminalId: null, paneKey: 'structured-agent-session-demo-a:leaf'
  }
  const second = { ...first, paneKey: 'structured-agent-session-demo-b:leaf' }
  const opens: unknown[] = []
  const host = mockHost({
    settings: { language: 'en' },
    requests: {
      'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
      'tower.snapshot': { ...empty, workers: [first, second], counts: { ...empty.counts, working: 2 } },
      'worker.open': (target) => {
        opens.push(target)
        return opens.length === 1 ? { kind: 'workspace', chatId: 'demo-b' } : { kind: 'focused' }
      }
    }
  })
  view = await mount(panel, { host })
  const rows = view.findAll({ type: 'ListItem', text: /Open workspace ↗/ })
  assert.equal(rows.length, 2)
  assert.match(rows[1].text, /Build.*Chat.*#past.*On track/)
  await view.press(rows[1])
  assert.deepEqual(opens, [taskTarget(second)])
  assert.ok(view.find({ text: /only open the workspace/ }))
  assert.ok(view.find({ text: 'orca_session_id:demo-b' }))
  assert.equal(view.find({ type: 'ListItem', text: /orca_session_id/ }), null)
  await view.press({ text: '中 / EN' })
  assert.ok(view.find({ text: /只能定位到工作区/ }))
  await view.press(view.findAll({ type: 'ListItem', text: /打开工作区 ↗/ })[0])
  assert.deepEqual(opens, [taskTarget(second), taskTarget(first)])
  assert.equal(view.find({ text: /只能定位到工作区/ }), null)
  assert.ok(!JSON.stringify(host.callsOf('plugin.request')).includes('worker.wake'))
})

test('navigation errors are localized and cleared when the worker disappears', async () => {
  const task = buildTask()
  const host = mockHost({
    settings: { language: 'en' },
    requests: {
      'quota.get': { state: 'ok', checkedAt: Date.now(), providers: [] },
      'tower.snapshot': { ...empty, workers: [task], counts: { ...empty.counts, L1: 1 } },
      'worker.open': async () => {
        throw new Error('discard')
      }
    }
  })
  view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /Build/ })
  assert.ok(view.find({ text: /Could not confirm the switch/ }))
  await view.press({ text: '中 / EN' })
  assert.ok(view.find({ text: /未能确认切换结果/ }))
  assert.ok(!JSON.stringify(view.tree()).includes('discard'))
  await view.post('tower.changed', empty)
  assert.equal(view.find({ text: /未能确认切换结果/ }), null)
})
