import { assert, test } from 'orca/testing'
import { ownerFor, parseWorktrees, wakeBridge, type WakeRequest } from './wakeup'
import type { WakeState } from './protocol'
import { cliCommand } from './local-process.mjs'

const worktreeId = 'repo::/projects/示例 项目'
const workspace = {
  id: worktreeId,
  name: 'demo',
  path: '/projects/示例 项目',
  branch: 'fix/build',
  hostId: 'local'
}
const local = {
  worktreeId,
  hostId: 'local',
  path: workspace.path,
  displayName: 'demo',
  bot: 'team bot',
  botOwner: { originChatSessionId: 'chat:demo-1' },
  preview: 'discard'
}
const dispatch = {
  dispatchId: 'ctx_demo',
  host: 'local',
  terminalState: 'active',
  terminal: 'term',
  workspace: worktreeId
}
const stage = { dispatch: 'dispatched', activity: 'quiet' }
const projection = {
  dispatchId: dispatch.dispatchId,
  host: { kind: 'local', id: 'local' },
  workspace: { id: worktreeId },
  stage,
  liveness: { verdict: 'live' }
}
const json = (result: object) => JSON.stringify({ ok: true, result })
const listing = json({
  worktrees: [
    local,
    { ...local, worktreeId: 'other', path: '/projects/other', bot: 'other' },
    { ...local, worktreeId: 'desk', path: '/projects/desk', botHome: true },
    { ...local, worktreeId: 'plain', path: '/projects/plain', bot: null },
    { ...local, hostId: 'remote' }
  ]
})
const request: WakeRequest = {
  workspace,
  terminalId: 'term',
  level: 'L1',
  locale: 'zh-CN',
  tag: 'abc123',
  trigger: 'idle',
  since: 0,
  failures: 0,
  manual: false,
  enabled: true,
  cooldownMinutes: 15
}
const incident = (): WakeState => ({ count: 0, last: {}, status: { kind: 'pending' } })

function fixture(responses: Record<string, string> = {}, now = () => 600_000) {
  const calls: string[][] = []
  const defaults: Record<string, string> = {
    ps: listing,
    'worker-list': json({ workers: [dispatch] }),
    'worker-show': json({ projection }),
    send: ''
  }
  const wake = wakeBridge(async (file, args, options) => {
    assert.equal(file, cliCommand())
    assert.equal(options.shell, false)
    assert.equal(options.timeout, 15_000)
    assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 1024 * 1024)
    calls.push(args)
    return responses[args[1]] ?? defaults[args[1]]
  }, now)
  return { wake, calls }
}

test('local worktree ID takes priority, exact paths support spaces and CJK, names never match', () => {
  const rows = parseWorktrees(listing)
  assert.equal(rows.length, 4)
  assert.ok(!JSON.stringify(rows).includes('discard'))
  const expected = { bot: 'team bot', worktreeId, chat: 'chat:demo-1' }
  assert.deepEqual(ownerFor(rows, { ...workspace, path: '/projects/other' }), expected)
  assert.deepEqual(ownerFor(rows, { ...workspace, id: 'other-id' }), expected)
  const skip = { kind: 'unmatched_workspace' }
  assert.deepEqual(ownerFor(rows, { ...workspace, id: undefined, path: '/projects/wrong' }), skip)
  assert.deepEqual(ownerFor([...rows, rows[0]], workspace), skip)
  assert.deepEqual(ownerFor([...rows, rows[0]], { ...workspace, id: undefined }), skip)
  for (const hostId of [null, undefined, 'remote', 'unknown']) {
    assert.deepEqual(ownerFor(rows, { ...workspace, hostId }), skip)
    assert.deepEqual(ownerFor(parseWorktrees(json({ worktrees: [{ ...local, hostId }] })), workspace), skip)
  }
  for (const bot of ['-flag', 'bad@bot', 'bad$name', 'x'.repeat(65)]) {
    const unsafe = parseWorktrees(json({ worktrees: [{ ...local, bot }] }))
    assert.deepEqual(ownerFor(unsafe, workspace), { kind: 'no_owner' })
  }
})

test('manual and automatic requests skip unknown hosts, bot homes, missing owners and unmatched workspaces', async () => {
  const { wake, calls } = fixture()
  for (const manual of [true, false]) {
    for (const hostId of [null, undefined, 'remote']) {
      assert.equal(
        (await wake({ ...request, manual, workspace: { ...workspace, hostId } }, incident())).kind,
        'unmatched_workspace'
      )
    }
    for (const [id, kind] of [
      ['desk', 'home_of_bot'],
      ['plain', 'no_owner'],
      ['lost', 'unmatched_workspace']
    ]) {
      const space = { ...workspace, id, path: '/projects/' + id }
      assert.equal((await wake({ ...request, workspace: space, manual }, incident())).kind, kind)
    }
  }
  assert.deepEqual(calls, [['worktree', 'ps', '--since', '7d', '--environment', 'local', '--json']])
})

test('a handoff needs one active local dispatch and cannot guess among terminals or workspaces', async () => {
  const other = { ...dispatch, terminal: 'other', dispatchId: 'ctx_other' }
  for (const workers of [
    [],
    [{ ...dispatch, host: 'remote' }],
    [{ ...dispatch, host: undefined }],
    [{ ...dispatch, terminalState: 'closed' }],
    [{ ...dispatch, workspace: 'elsewhere' }],
    [{ ...dispatch, dispatchId: '--invalid' }],
    [dispatch, dispatch],
    [other, { ...other, dispatchId: 'ctx_another' }]
  ]) {
    const { wake, calls } = fixture({ 'worker-list': json({ workers }) })
    const state = incident()
    assert.equal((await wake(request, state)).kind, 'no_dispatch')
    assert.equal((await wake({ ...request, manual: true }, state)).kind, 'no_dispatch')
    assert.deepEqual(
      calls.map((args) => args[1]),
      ['ps', 'worker-list']
    )
    assert.deepEqual(state, incident())
  }
  const { wake, calls } = fixture({ 'worker-list': json({ workers: [other, dispatch] }) })
  assert.equal((await wake(request, incident())).kind, 'sent')
  assert.equal(calls[2][3], dispatch.dispatchId)
  assert.equal((await wake({ ...request, terminalId: null }, incident())).kind, 'no_dispatch')
  assert.equal((await fixture().wake({ ...request, terminalId: null }, incident())).kind, 'sent')
})

test('completed, exited or changed dispatches are stale and consume no cooldown or budget', async () => {
  for (const patch of [
    { liveness: { verdict: 'exited' } },
    { dispatchId: 'another' },
    { host: { kind: 'remote' } },
    { workspace: { id: 'other' } },
    ...['completed', 'settled', 'failed', 'stopped'].map((dispatch) => ({ stage: { dispatch } }))
  ]) {
    const { wake, calls } = fixture({ 'worker-show': json({ projection: { ...projection, ...patch } }) })
    const state = incident()
    assert.equal((await wake(request, state)).kind, 'stale')
    assert.deepEqual(
      calls.map((args) => args[1]),
      ['ps', 'worker-list', 'worker-show']
    )
    assert.deepEqual(state, incident())
  }
})

for (const activity of ['active', 'working']) {
  test(`native live + ${activity} suppresses idle pings only and is rechecked before sending`, async () => {
    const active = { ...projection, stage: { ...stage, activity } }
    const { wake, calls } = fixture({ 'worker-show': json({ projection: active }) })
    const state = incident()
    assert.deepEqual(await wake(request, state), { kind: 'live_active' })
    assert.deepEqual(state, incident())
    assert.equal((await wake({ ...request, trigger: 'failures', failures: 2 }, state)).kind, 'sent')
    assert.deepEqual(
      calls.map((args) => args[1]),
      ['ps', 'worker-list', 'worker-show', 'worker-show', 'send']
    )
  })
}

test('automatic sends use local JSON discovery, independent TTLs, originating chat and a two-ping cap', async () => {
  let time = 600_000
  const { wake, calls } = fixture({}, () => time)
  const state = incident()
  assert.equal((await wake({ ...request, enabled: false }, state)).kind, 'auto_wake_disabled')
  assert.equal(calls.length, 0)
  assert.deepEqual(await wake(request, state), { kind: 'sent', bot: 'team bot', manual: false })
  assert.deepEqual(calls[1], [
    'orchestration',
    'worker-list',
    '--terminal-state',
    'active',
    '--environment',
    'local',
    '--json'
  ])
  assert.deepEqual(calls[2], [
    'orchestration',
    'worker-show',
    '--dispatch',
    'ctx_demo',
    '--environment',
    'local',
    '--full',
    '--json'
  ])
  assert.deepEqual(calls[3].slice(0, -1), [
    'orchestration',
    'send',
    '--environment',
    'local',
    '--from',
    'plugin:dispatch-watchtower',
    '--to',
    'bot:team bot',
    '--chat',
    'chat:demo-1',
    '--type',
    'handoff',
    '--subject',
    '[Watchtower L1] 简单看看: demo',
    '--body'
  ])
  const body = calls[3].at(-1)!
  assert.match(body, /fix\/build.*#abc123.*静默 10 分钟/)
  assert.match(body, /worker-show --dispatch ctx_demo/)
  assert.match(body, /聊天模式/)
  assert.match(body, /无需回复.*回复无法送达插件/)
  assert.ok(!body.includes('discard'))
  assert.equal((await wake(request, state)).kind, 'cooldown')
  time += 29_999
  assert.equal(
    (await wake({ ...request, level: 'L2', trigger: 'failures', failures: 4 }, state)).kind,
    'sent'
  )
  assert.equal(calls[5].at(-3), '[Watchtower L2] 他有问题，锤他: demo')
  const zhBody = calls[5].at(-1)!
  assert.match(zhBody, /工具连续失败 4 次.*10 分钟/)
  assert.match(zhBody, /get_routing.py --slot S4 --json/)
  assert.match(zhBody, /总控或工作流.*两轮.*不可逆.*Needs you/)
  assert.equal((await wake(request, state)).kind, 'incident_cap')
  assert.equal(state.count, 2)
  time++
  assert.equal((await wake({ ...request, locale: 'en', level: 'L2' }, incident())).kind, 'sent')
  assert.equal(calls[8].at(-3), '[Watchtower L2] Bonk it: demo')
  const enBody = calls[8].at(-1)!
  assert.match(enBody, /worker-show --dispatch ctx_demo/)
  assert.match(enBody, /Inspect the live worker first/)
  assert.match(enBody, /coordinator or workflow.*L3.*Needs you.*two rounds.*irreversible/)
  assert.match(enBody, /do not reply/)
  assert.ok(!/[\u4e00-\u9fff]/.test(enBody))
  time += 30_000
  await wake(request, incident())
  assert.deepEqual(
    calls.map((a) => a[1]),
    [
      'ps',
      'worker-list',
      'worker-show',
      'send',
      'worker-show',
      'send',
      'worker-list',
      'worker-show',
      'send',
      'ps',
      'worker-list',
      'worker-show',
      'send'
    ]
  )
})

test('unsafe or missing origin chat IDs are never forwarded', async () => {
  for (const originChatSessionId of [null, undefined, '--flag', 'two words', 'a'.repeat(129)]) {
    const { wake, calls } = fixture({
      ps: json({ worktrees: [{ ...local, botOwner: { originChatSessionId } }] })
    })
    assert.equal((await wake(request, incident())).kind, 'sent')
    assert.ok(!calls.at(-1)!.includes('--chat'))
  }
})

test('CLI errors stay opaque, only attempted sends consume a slot, stale lookups never send', async () => {
  const wake = wakeBridge(async (_, args) => {
    if (args[1] === 'ps') return listing
    if (args[1] === 'worker-list') return json({ workers: [dispatch] })
    if (args[1] === 'worker-show') return json({ projection })
    throw new Error('timeout: discard')
  })
  const state = incident()
  assert.deepEqual(await wake(request, state, () => false), { kind: 'stale' })
  assert.equal(state.count, 0)
  assert.deepEqual(await wake(request, state), { kind: 'error' })
  assert.equal(state.count, 1)
  assert.equal((await wake(request, state)).kind, 'cooldown')
  for (const name of ['ps', 'worker-list', 'worker-show']) {
    const invalid = fixture({ [name]: 'invalid' })
    const ledger = incident()
    assert.deepEqual(await invalid.wake(request, ledger), { kind: 'error' })
    assert.deepEqual(ledger, incident())
    assert.ok(!invalid.calls.some((a) => a[1] === 'send'))
  }
})

test('simultaneous lookups share discovery, and a configured cooldown ends on its exact boundary', async () => {
  let clock = 0
  const { wake, calls } = fixture({}, () => clock)
  const state = incident()
  const input = { ...request, cooldownMinutes: 1 }
  const results = await Promise.all([wake(input, state), wake(input, state)])
  assert.deepEqual(
    results.map((result) => result.kind),
    ['sent', 'cooldown']
  )
  assert.equal(calls.filter((args) => args[1] === 'ps').length, 1)
  assert.equal(calls.filter((args) => args[1] === 'worker-list').length, 1)
  clock = 59_999
  assert.equal((await wake(input, state)).kind, 'cooldown')
  clock++
  assert.equal((await wake(input, state)).kind, 'sent')
  assert.equal(calls.filter((args) => args[1] === 'send').length, 2)
  assert.equal((await wake({ ...input, level: 'L2' }, state)).kind, 'incident_cap')
})
