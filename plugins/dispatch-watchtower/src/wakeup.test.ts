import { assert, test } from 'orca/testing'
import { ownerFor, parseWorktrees, wakeBridge, type WakeRequest } from './wakeup'
import type { WakeState } from './protocol'
import { cliCommand } from './local-process.mjs'

const listing = [
  'demo · repo · host=local · active 1m ago · under bot team bot',
  '--worktree id:repo::/projects/demo',
  '  last asked: under bot ignore',
  'demo · other · host=local · active 1m ago · under bot other',
  '--worktree id:other::/projects/other',
  'desk · bots (folder) · host=local · active 2m ago · home of bot team bot',
  '--worktree id:folder:desk  /projects/desk',
  'plain · repo · host=local · active 2m ago',
  '--worktree id:repo::/projects/plain',
  '  last said: under bot ignore',
  'remote · repo · host=remote · active 1m ago · under bot ignore',
  '--worktree id:repo::/projects/remote'
].join('\n')
const request: WakeRequest = {
  workspace: { name: 'demo', path: '/projects/demo', branch: 'fix/build' },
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

test('worktree selectors win over names, fallbacks must be unique, local and owned', () => {
  const rows = parseWorktrees(listing)
  assert.equal(rows.length, 4)
  assert.deepEqual(ownerFor(rows, request.workspace!), { bot: 'team bot' })
  const other = { name: 'demo', path: '', branch: null }
  assert.deepEqual(ownerFor(rows, other), { kind: 'unmatched_workspace' })
  assert.deepEqual(ownerFor(rows, { ...other, project: 'other' }), { bot: 'other' })
  assert.deepEqual(ownerFor(rows, { ...request.workspace!, hostId: 'remote' }), {
    kind: 'unmatched_workspace'
  })
  for (const value of ['-flag', 'bad@bot', 'bad$name', 'x'.repeat(65)]) {
    const unsafe = parseWorktrees(listing.replace('team bot', value))
    assert.deepEqual(ownerFor(unsafe, request.workspace!), { kind: 'no_owner' })
  }
})

test('manual and automatic requests skip bot homes, missing owners and unmatched workspaces', async () => {
  const calls: string[][] = []
  const wake = wakeBridge(async (_, args) => {
    calls.push(args)
    return listing
  })
  for (const [name, kind] of [
    ['desk', 'home_of_bot'],
    ['plain', 'no_owner'],
    ['lost', 'unmatched_workspace']
  ]) {
    for (const manual of [true, false]) {
      const workspace = { name, path: '/projects/' + name, branch: null }
      assert.equal((await wake({ ...request, workspace, manual }, incident())).kind, kind)
    }
  }
  assert.deepEqual(calls, [['worktree', 'ps', '--since', '7d', '--environment', 'local']])
})

test('automatic sends use fixed local arguments, independent cooldowns, two attempts and a 60s cache', async () => {
  let time = 600_000
  const calls: string[][] = []
  const wake = wakeBridge(
    async (file, args, options) => {
      assert.equal(file, cliCommand())
      assert.equal(options.shell, false)
      assert.equal(options.timeout, 15_000)
      assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 1024 * 1024)
      calls.push(args)
      return listing
    },
    () => time
  )
  const state = incident()
  assert.equal((await wake({ ...request, enabled: false }, state)).kind, 'auto_wake_disabled')
  assert.equal(calls.length, 0)
  assert.deepEqual(await wake(request, state), { kind: 'sent', bot: 'team bot', manual: false })
  assert.deepEqual(calls[1].slice(0, -1), [
    'orchestration',
    'send',
    '--environment',
    'local',
    '--from',
    'plugin:dispatch-watchtower',
    '--to',
    'bot:team bot',
    '--type',
    'handoff',
    '--subject',
    '[Watchtower L1] 简单看看: demo',
    '--body'
  ])
  assert.match(calls[1].at(-1)!, /fix\/build.*#abc123.*静默 10 分钟/)
  assert.match(calls[1].at(-1)!, /聊天模式/)
  assert.equal(
    calls[1].at(-1)!.split('\n').at(-1),
    '本消息由调度塔自动触发，无需回复（回复无法送达插件）；请在你的会话里直接核查并处理。'
  )
  assert.equal((await wake(request, state)).kind, 'cooldown')
  time += 59_999
  assert.equal(
    (await wake({ ...request, level: 'L2', trigger: 'failures', failures: 4 }, state)).kind,
    'sent'
  )
  assert.equal(calls[2].at(-3), '[Watchtower L2] 他有问题，锤他: demo')
  const zhBody = calls[2].at(-1)!
  assert.match(zhBody, /工具连续失败 4 次.*10 分钟/)
  assert.match(zhBody, /get_routing.py --slot S4 --json/)
  assert.match(zhBody, /总控或工作流.*两轮.*不可逆.*Needs you/)
  assert.equal((await wake(request, state)).kind, 'incident_cap')
  assert.equal(state.count, 2)
  time++
  const next = incident()
  assert.equal((await wake({ ...request, locale: 'en', level: 'L2' }, next)).kind, 'sent')
  assert.equal(calls[3][0], 'worktree')
  assert.equal(calls[4].at(-3), '[Watchtower L2] Bonk it: demo')
  const enBody = calls[4].at(-1)!
  assert.match(enBody, /Inspect the live worker first/)
  assert.match(enBody, /coordinator or workflow.*L3.*Needs you.*two rounds.*irreversible/)
  assert.ok(!/rate limit|upstream outage|human prompt/i.test(enBody))
  assert.equal(
    enBody.split('\n').at(-1),
    'Sent by Dispatch Watchtower; do not reply to this message. Inspect and handle it directly in your own chat.'
  )
  assert.ok(!/[\u4e00-\u9fff]/.test(enBody))
})

test('CLI errors are opaque, ambiguous timeouts consume a slot, stale lookups never send', async () => {
  const wake = wakeBridge(async (_, args) => {
    if (args[0] === 'worktree') return listing
    throw new Error('timeout: discard')
  })
  const state = incident()
  assert.deepEqual(await wake(request, state, () => false), { kind: 'stale' })
  assert.equal(state.count, 0)
  assert.deepEqual(await wake(request, state), { kind: 'error' })
  assert.equal(state.count, 1)
  assert.equal((await wake(request, state)).kind, 'cooldown')
  const offline = wakeBridge(async () => {
    throw new Error('unavailable')
  })
  assert.deepEqual(await offline(request, incident()), { kind: 'error' })
})

test('simultaneous lookups share discovery, and a configured cooldown ends on its exact boundary', async () => {
  let clock = 0
  let sent = 0
  let scans = 0
  const wake = wakeBridge(
    async (_, args) => {
      if (args[0] === 'worktree') scans++
      else sent++
      return listing
    },
    () => clock
  )
  const state = incident()
  const input = { ...request, cooldownMinutes: 1 }
  const results = await Promise.all([wake(input, state), wake(input, state)])
  assert.deepEqual(
    results.map((result) => result.kind),
    ['sent', 'cooldown']
  )
  assert.equal(scans, 1)
  assert.equal(sent, 1)
  clock = 59_999
  assert.equal((await wake(input, state)).kind, 'cooldown')
  clock++
  assert.equal((await wake(input, state)).kind, 'sent')
  assert.equal(sent, 2)
  assert.equal((await wake({ ...input, level: 'L2' }, state)).kind, 'incident_cap')
})
