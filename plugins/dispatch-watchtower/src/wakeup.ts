import { cliCommand, execute } from './local-process.mjs'
import { messages } from './i18n'
import type { Locale, WakeLevel, WakeState, WakeStatus } from './protocol'

export type Workspace = {
  id?: string
  path: string
  name: string
  branch: string | null
  hostId?: string | null
}
type Ownership =
  | { bot: string; worktreeId: string; chat?: string }
  | { kind: 'home_of_bot' | 'no_owner' | 'unmatched_workspace' }
type Row = { worktreeId: string; path: string; owner: Ownership }
type Dispatch = { dispatchId: string; terminal: string | null; workspace: string | null }
const validBot = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/
const validId = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/

function resultOf(output: string) {
  const data = JSON.parse(output)
  if (data?.ok === false || !data?.result) throw new Error('Invalid CLI result')
  return data.result
}

// Keep only identity and routing fields. The listing may also contain prompts and previews.
export function parseWorktrees(output: string): Row[] {
  const { worktrees } = resultOf(output)
  if (!Array.isArray(worktrees)) throw new Error('Missing workspace list')
  const rows: Row[] = []
  for (const row of worktrees) {
    if (row?.hostId !== 'local' || typeof row.worktreeId !== 'string' || !row.worktreeId) continue
    const { worktreeId, bot } = row
    const chat = row.botOwner?.originChatSessionId
    let owner: Ownership
    if (row.botHome === true) owner = { kind: 'home_of_bot' }
    else if (typeof bot !== 'string' || !validBot.test(bot)) owner = { kind: 'no_owner' }
    else {
      owner = { worktreeId, bot }
      if (typeof chat === 'string' && validId.test(chat)) owner.chat = chat
    }
    rows.push({ worktreeId, path: typeof row.path === 'string' ? row.path : '', owner })
  }
  return rows
}

export function ownerFor(rows: Row[], workspace: Workspace): Ownership {
  const skip = { kind: 'unmatched_workspace' } as const
  if (workspace.hostId !== 'local') return skip
  const ids = rows.filter((r) => r.worktreeId === workspace.id)
  if (ids.length) return ids.length === 1 ? ids[0].owner : skip
  const paths = rows.filter((r) => workspace.path && r.path === workspace.path)
  return paths.length === 1 ? paths[0].owner : skip
}

function parseDispatches(output: string): Dispatch[] {
  const { workers } = resultOf(output)
  if (!Array.isArray(workers)) throw new Error('Missing dispatch list')
  return workers
    .filter(
      (row) => row?.host === 'local' && (row.terminalState === undefined || row.terminalState === 'active')
    )
    .map(({ dispatchId, terminal, workspace }) => ({ dispatchId, terminal, workspace }))
}

function dispatchFor(rows: Dispatch[], worktreeId: string, terminalId: string | null) {
  const exact = rows.filter((r) => terminalId && r.terminal === terminalId)
  const matches = exact.length ? exact : rows.filter((r) => r.workspace === worktreeId)
  if (matches.length !== 1) return
  const { workspace, dispatchId } = matches[0]
  if (workspace && workspace !== worktreeId) return
  if (typeof dispatchId === 'string' && validId.test(dispatchId)) return dispatchId
}

function checkProjection(
  output: string,
  dispatchId: string,
  worktreeId: string,
  idle: boolean
): WakeStatus | undefined {
  const { projection } = resultOf(output)
  if (!projection) return { kind: 'error' }
  const { stage, liveness, host, workspace } = projection
  if (
    (projection.dispatchId !== undefined && projection.dispatchId !== dispatchId) ||
    (host && host.kind !== 'local') ||
    (workspace && workspace.id !== worktreeId) ||
    liveness?.verdict === 'exited' ||
    ['completed', 'settled', 'failed', 'stopped'].includes(stage?.dispatch)
  )
    return { kind: 'stale' }
  if (idle && liveness?.verdict === 'live' && ['active', 'working'].includes(stage?.activity))
    return { kind: 'live_active' }
  if (typeof stage?.dispatch !== 'string' || !stage.dispatch) return { kind: 'error' }
}

export type WakeRequest = {
  workspace?: Workspace
  terminalId: string | null
  level: WakeLevel
  locale: Locale
  tag: string
  failures: number
  trigger: 'idle' | 'failures'
  since: number
  manual: boolean
  enabled: boolean
  cooldownMinutes: unknown
}

// Keep workspace metadata separate from display titles, tool payloads and CLI output.
function message(req: WakeRequest, workspace: Workspace, dispatchId: string, now: number) {
  const zh = req.locale === 'zh-CN'
  const t = messages[req.locale]
  const folder = workspace.path.split(/[\\/]/).filter(Boolean).at(-1) || ''
  const safe = (value: string) => /^[\p{L}\p{N}._ -]{1,80}$/u.test(value)
  const name = safe(workspace.name) ? workspace.name : safe(folder) ? folder : '—'
  const branch =
    workspace.branch && /^[\p{L}\p{N}._-][\p{L}\p{N}._\/-]{0,99}$/u.test(workspace.branch)
      ? workspace.branch
      : '—'
  const id = req.tag.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6) || '—'
  const subject = '[Watchtower ' + req.level + '] ' + t.stage[req.level] + ': ' + name
  const elapsed = Math.max(0, Math.floor((now - req.since) / 1000))
  const duration =
    elapsed < 60 ? elapsed + (zh ? ' 秒' : ' s') : Math.floor(elapsed / 60) + (zh ? ' 分钟' : ' min')
  const reason =
    req.trigger === 'idle'
      ? (zh ? '静默 ' : 'Quiet for ') + duration
      : t.triggers.failures(req.failures) + ' (' + duration + ')'
  const review = 'python3 ~/.agents/skills/orca-model-routing/scripts/get_routing.py --slot S4 --json'
  const inspect =
    'orca orchestration worker-show --dispatch ' + dispatchId + ' --environment local --full --json'
  const body = zh
    ? [
        '工作区 ' + name + ' · 分支 ' + branch + ' · 任务 #' + id + ' · ' + reason,
        inspect,
        '先核对任务的实时状态，聊天模式下的长任务可能仍在运行。若有失败，先查第一次失败的原因。',
        '若已到 L2 或确认卡住，运行 ' + review + '，考虑请另一模型家族做只读复核。',
        t.circuitBreaker,
        '本消息由调度塔自动触发，无需回复（回复无法送达插件）；请在你的会话里直接核查并处理。'
      ]
    : [
        'Workspace ' + name + ' · Branch ' + branch + ' · Worker #' + id + ' · ' + reason,
        inspect,
        'Inspect the live worker first. Long chat tasks may still be running. Check the first failure if any.',
        'At L2 or if genuinely stuck, run ' +
          review +
          ' and consider a read-only review by another model family.',
        t.circuitBreaker,
        'Sent by Dispatch Watchtower; do not reply to this message. Inspect and handle it directly in your own chat.'
      ]
  return { subject, body: body.join('\n') }
}

export function wakeBridge(run = execute, now = Date.now) {
  const cli = cliCommand()
  const options = { shell: false, timeout: 15_000, maxBuffer: 1024 * 1024 } as const
  function cached<T>(args: string[], parse: (raw: string) => T, ttl: number) {
    let cache: T | undefined
    let expires = 0
    let pending: Promise<T> | undefined
    return async () => {
      if (cache !== undefined && now() < expires) return cache
      pending ??= run(cli, args, options)
        .then((raw) => {
          cache = parse(raw)
          expires = now() + ttl
          return cache
        })
        .finally(() => {
          pending = undefined
        })
      return pending
    }
  }
  const worktrees = cached(
    ['worktree', 'ps', '--since', '7d', '--environment', 'local', '--json'],
    parseWorktrees,
    60_000
  )
  const dispatches = cached(
    ['orchestration', 'worker-list', '--terminal-state', 'active', '--environment', 'local', '--json'],
    parseDispatches,
    30_000
  )

  // The worker owns this ledger for just one incident. Reserve before sending:
  // a timed-out CLI may already have delivered the message.
  return async (
    req: WakeRequest,
    ledger: WakeState,
    current = () => true,
    persist?: () => Promise<void>
  ): Promise<WakeStatus> => {
    if (!req.manual && !req.enabled) return { kind: 'auto_wake_disabled' }
    const minutes = req.cooldownMinutes
    const cooldown = typeof minutes === 'number' && minutes >= 1 && minutes <= 180 ? minutes : 15
    function blocked(): WakeStatus | undefined {
      if (!req.manual && ledger.count >= 2) return { kind: 'incident_cap' }
      const last = ledger.last[req.level]
      if (last !== undefined && now() < last + cooldown * 60_000)
        return { kind: 'cooldown', until: last + cooldown * 60_000 }
    }
    const skip = blocked()
    if (skip) return skip
    if (req.workspace?.hostId !== 'local') return { kind: 'unmatched_workspace' }
    try {
      const owner = ownerFor(await worktrees(), req.workspace)
      if (!('bot' in owner)) return owner
      if (!current()) return { kind: 'stale' }
      const dispatchId = dispatchFor(await dispatches(), owner.worktreeId, req.terminalId)
      if (!dispatchId) return { kind: 'no_dispatch' }
      if (!current()) return { kind: 'stale' }
      // Always check the native projection afresh, even when both listings are cached.
      const projection = await run(
        cli,
        [
          'orchestration',
          'worker-show',
          '--dispatch',
          dispatchId,
          '--environment',
          'local',
          '--full',
          '--json'
        ],
        options
      )
      if (!current()) return { kind: 'stale' }
      const decision = checkProjection(projection, dispatchId, owner.worktreeId, req.trigger === 'idle')
      if (decision) return decision
      // Another request can reserve a slot during the lookups.
      const conflict = blocked()
      if (conflict) return conflict
      const time = now()
      const { subject, body } = message(req, req.workspace, dispatchId, time)
      ledger.last[req.level] = time
      if (!req.manual) ledger.count++
      if (persist) {
        await persist()
        if (!current()) return { kind: 'stale' }
      }
      await run(
        cli,
        [
          'orchestration',
          'send',
          '--environment',
          'local',
          '--from',
          'plugin:dispatch-watchtower',
          '--to',
          'bot:' + owner.bot,
          ...(owner.chat ? ['--chat', owner.chat] : []),
          '--type',
          'handoff',
          '--subject',
          subject,
          '--body',
          body
        ],
        options
      )
      return { kind: 'sent', bot: owner.bot, manual: req.manual }
    } catch {
      return { kind: 'error' }
    }
  }
}
