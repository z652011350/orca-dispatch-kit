import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { PluginEvents } from 'orca/worker'
import { cliCommand, type execute } from './local-process.mjs'
import { taskTarget } from './protocol'
import * as main from './worker'

const folder = 'folder:demo'
const paneKey = 'structured-agent-session-example-two:leaf'
const first = {
  paneKey: 'structured-agent-session-example-one:leaf',
  orcaSessionId: 'example-one',
  state: 'working'
}
const second = { paneKey, orcaSessionId: 'example-two', state: 'working' }
const home = {
  hostId: 'local',
  worktreeId: folder,
  botHome: true,
  bot: 'Demo',
  agents: [first, second],
  preview: 'discard'
}
const tree = {
  ...home,
  botHome: false,
  worktreeId: 'work',
  identity: { key: 'demo' },
  botOwner: { originChatSessionId: first.orcaSessionId }
}
const listing = {
  bot: 'Demo',
  chats: [first, second].map((a) => ({ id: a.orcaSessionId, closed: false, title: 'discard' }))
}
const result = (value: object) => JSON.stringify({ ok: true, result: value })
const local = ['--environment', 'local', '--json']
const ps = ['worktree', 'ps', '--since', '7d', ...local]
const chats = ['bot', 'chats', '--bot', 'Demo', ...local]
let worker: TestWorker
let calls: string[][]

async function start(respond: (args: string[]) => string | Promise<string>) {
  calls = []
  const run: typeof execute = async (file, args, options) => {
    assert.equal(file, cliCommand())
    assert.equal(options.shell, false)
    assert.ok(options.timeout > 0 && options.maxBuffer > 0)
    calls.push(args)
    return respond(args)
  }
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'statusBar.update': { ok: true },
      'workspace.open': { opened: true },
      'terminal.focus': { focused: true }
    }
  })
  worker = await mountWorker({ ...main, default: (orca) => main.default(orca, run) }, { host })
  return host
}

afterEach(async () => {
  await worker.deactivate()
  assert.deepEqual(worker.logs, [])
  assert.deepEqual(worker.refusals, [])
  assert.ok(!JSON.stringify(worker.posts).includes('discard'))
  assert.ok(!JSON.stringify(worker.host.data().storage).includes('discard'))
  assert.deepEqual(worker.host.callsOf('notifications.show'), [])
})

const event = (fields: Partial<PluginEvents['agent.status.changed']> = {}) =>
  worker.emit('agent.status.changed', {
    workspaceId: folder,
    workspaceListId: folder,
    paneKey,
    sessionId: 'provider-session',
    state: 'working',
    receivedAt: Date.now(),
    ...fields
  })

async function card() {
  const data = await worker.request('tower.snapshot')
  return taskTarget(data.workers[0])
}

test('Bot chat without a terminal opens the exact active chat, never the first or the provider ID', async () => {
  const host = await start((args) => {
    if (args[0] === 'worktree') return result({ worktrees: [tree, home] })
    if (args[2] !== 'open') return result(listing)
    return result({ bot: 'Demo', chatId: 'example-two', focused: true })
  })
  await event()
  const before = await worker.request('tower.snapshot')
  assert.equal(before.workers[0].terminalId, null)
  assert.deepEqual(await worker.request('worker.open', await card()), { kind: 'focused' })
  assert.deepEqual(calls, [
    ps,
    chats,
    ['bot', 'chats', 'open', 'chat:example-two', '--bot', 'Demo', '--focus', ...local]
  ])
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.deepEqual(host.callsOf('terminal.focus'), [])
  assert.deepEqual(await worker.request('tower.snapshot'), before)
})

test('regular chat only requests its exact workspace even if a bot owns multiple workers', async () => {
  const host = await start(() => result({ worktrees: [home, tree] }))
  await event({ workspaceId: 'work', workspaceListId: 'identity:demo', sessionId: undefined })
  const target = await card()
  assert.deepEqual(await worker.request('worker.open', target), { kind: 'workspace', chatId: 'example-two' })
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'identity:demo' }])
  assert.deepEqual(host.callsOf('terminal.focus'), [])
  assert.deepEqual(calls, [ps])
})

test('terminal focus requires a live matching handle and session and a positive host result', async () => {
  const host = await start(() => '')
  await event({ paneKey: 'pane', terminalId: 'term', workspaceListId: 'identity:demo' })
  const target = await card()
  const live = {
    terminalId: 'term',
    sessionId: 'provider-session',
    agent: 'codex',
    title: null,
    state: 'working',
    stateStartedAt: target.stateStartedAt
  }
  for (const agents of [[], [live, live], [{ ...live, sessionId: 'new' }], [{ ...live, state: 'done' }]]) {
    host.respond('agents.list', { agents })
    assert.deepEqual(await worker.request('worker.open', target), { kind: 'stale' })
  }
  assert.deepEqual(host.callsOf('terminal.focus'), [])
  host.respond('agents.list', { agents: [live] })
  assert.deepEqual(await worker.request('worker.open', target), { kind: 'focused' })
  assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term' }])
  host.respond('terminal.focus', { focused: false })
  assert.deepEqual(await worker.request('worker.open', target), { kind: 'failed' })
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.deepEqual(calls, [])
})

test('no navigation from forged, missing, replaced or retired targets', async () => {
  const host = await start(() => '')
  await event()
  const target = await card()
  for (const change of [
    { paneKey: 'other' },
    { workspaceId: 'other' },
    { workspaceListId: null },
    { terminalId: 'invented' },
    { sessionId: 'other' },
    { stateStartedAt: 1 }
  ])
    assert.deepEqual(await worker.request('worker.open', { ...target, ...change }), { kind: 'stale' })
  await event({ sessionId: 'new' })
  assert.deepEqual(await worker.request('worker.open', target), { kind: 'stale' })
  await event({ sessionId: 'new', state: 'done' })
  assert.deepEqual(await worker.request('worker.open', target), { kind: 'stale' })
  await event({ paneKey: 'unknown' })
  assert.deepEqual(await worker.request('worker.open', await card()), { kind: 'unavailable' })
  assert.deepEqual(calls, [])
  assert.deepEqual(host.callsOf('workspace.open'), [])
})

test('do not guess across stale, ambiguous or remote panes or closed bot chats', async () => {
  let inventory = result({ worktrees: [home] })
  let available = result(listing)
  const host = await start((args) => (args[0] === 'worktree' ? inventory : available))
  await event()
  const target = await card()
  for (const worktrees of [
    [],
    [home, home],
    [{ ...home, agents: [second, second] }],
    [{ ...home, hostId: 'ssh:demo' }],
    [{ ...home, agents: [first] }],
    [{ ...home, agents: [{ ...second, state: 'done' }] }],
    [{ ...home, agents: [{ ...second, orcaSessionId: '--invalid' }] }]
  ]) {
    inventory = result({ worktrees })
    assert.deepEqual(await worker.request('worker.open', target), { kind: 'stale' })
  }
  inventory = result({ worktrees: [home] })
  for (const rows of [
    [],
    [listing.chats[0]],
    [{ ...listing.chats[1], closed: true }],
    [...listing.chats, listing.chats[1]]
  ]) {
    available = result({ bot: 'Demo', chats: rows })
    assert.deepEqual(await worker.request('worker.open', target), { kind: 'stale' })
  }
  available = 'discard'
  assert.deepEqual(await worker.request('worker.open', target), { kind: 'failed' })
  assert.ok(calls.every((args) => !args.includes('open')))
  assert.deepEqual(host.callsOf('workspace.open'), [])
})

test('a task that finishes during a bot lookup cannot open a tab', async () => {
  let resolve!: (result: string) => void
  let started!: () => void
  const waiting = new Promise<void>((done) => {
    started = done
  })
  const pending = new Promise<string>((done) => {
    resolve = done
  })
  await start((args) => {
    if (args[0] === 'worktree') return result({ worktrees: [home] })
    started()
    return pending
  })
  await event()
  const response = worker.request('worker.open', await card())
  await waiting
  await event({ state: 'done' })
  resolve(result(listing))
  assert.deepEqual(await response, { kind: 'stale' })
  assert.deepEqual(calls, [ps, chats])
})

test('a chat-shaped terminal field never reaches terminal.focus and a negative bot response fails', async () => {
  const host = await start((args) => {
    if (args[0] === 'worktree') return result({ worktrees: [home] })
    if (args[2] !== 'open') return result(listing)
    return result({ bot: 'Demo', chatId: second.orcaSessionId, focused: false })
  })
  await event({ terminalId: 'structured-agent-session-example-two' })
  assert.deepEqual(await worker.request('worker.open', await card()), { kind: 'failed' })
  assert.deepEqual(host.callsOf('terminal.focus'), [])
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.equal(calls.length, 3)
})

test('a workspace identity change cannot redirect an old card even with the same path and pane', async () => {
  const host = await start(() => result({ worktrees: [tree] }))
  await event({ workspaceId: tree.worktreeId, workspaceListId: 'identity:old' })
  assert.deepEqual(await worker.request('worker.open', await card()), { kind: 'stale' })
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.deepEqual(calls, [ps])
})
