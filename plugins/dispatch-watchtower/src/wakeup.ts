import { cliCommand, execute } from './local-process.mjs'
import { messages } from './i18n'
import type { Locale, WakeLevel, WakeState, WakeStatus } from './protocol'

export type Workspace = {
  path: string
  name: string
  project?: string | null
  branch: string | null
  hostId?: string | null
}
type Ownership = { bot: string } | { kind: 'home_of_bot' | 'no_owner' | 'unmatched_workspace' }
type Row = { path: string; name: string; project: string; owner: Ownership }
const validBot = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/

// Only the header and its immediately following worktree selector are evidence.
// Agent descriptions below them can contain arbitrary user text.
export function parseWorktrees(output: string): Row[] {
  const rows: Row[] = []
  const lines = output.split(/\r?\n/)
  for (let i = 0; i < lines.length - 1; i++) {
    if (!/^\S/.test(lines[i]) || !lines[i].includes(' · host=local · ')) continue
    const [name, project, host, ...details] = lines[i].split(' · ')
    if (!name || !project || host !== 'host=local') continue
    const selector = /^--worktree id:(?:[^\s]+?::|folder:\S+\s+)(.+)$/.exec(lines[i + 1])
    if (!selector) continue
    const owners = details.filter((part) => part.startsWith('under bot '))
    const bot = owners.length === 1 ? owners[0].slice('under bot '.length).trim() : ''
    const owner: Ownership = details.some((part) => /^home of bot(?: |$)/.test(part))
      ? { kind: 'home_of_bot' }
      : validBot.test(bot)
        ? { bot }
        : { kind: 'no_owner' }
    rows.push({ name, project: project.replace(/ \(folder\)$/, ''), path: selector[1], owner })
  }
  return rows
}

export function ownerFor(rows: Row[], workspace: Workspace): Ownership {
  const skip = { kind: 'unmatched_workspace' } as const
  if (workspace.hostId && workspace.hostId !== 'local') return skip
  const exact = rows.filter((r) => workspace.path && r.path === workspace.path)
  if (exact.length) return exact.length === 1 ? exact[0].owner : skip
  const fallback = rows.filter(
    (r) => r.name === workspace.name && (!workspace.project || r.project === workspace.project)
  )
  return fallback.length === 1 ? fallback[0].owner : skip
}

export type WakeRequest = {
  workspace?: Workspace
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
function message(req: WakeRequest, workspace: Workspace, now: number) {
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
  const body = zh
    ? [
        '工作区 ' + name + ' · 分支 ' + branch + ' · 任务 #' + id + ' · ' + reason,
        '先核对任务的实时状态，聊天模式下的长任务可能仍在运行。若有失败，先查第一次失败的原因。',
        '若已到 L2 或确认卡住，运行 ' + review + '，考虑请另一模型家族做只读复核。',
        '只有达到 L3 条件（等待人工处理、上游限流或中断）才打扰负责人。',
        '本消息由调度塔自动触发，无需回复（回复无法送达插件）；请在你的会话里直接核查并处理。'
      ]
    : [
        'Workspace ' + name + ' · Branch ' + branch + ' · Worker #' + id + ' · ' + reason,
        'Inspect the live worker first. Long chat tasks may still be running. Check the first failure if any.',
        'At L2 or if genuinely stuck, run ' +
          review +
          ' and consider a read-only review by another model family.',
        'Only interrupt the owner at L3 (human prompt, rate limit or upstream outage).',
        'Sent by Dispatch Watchtower; do not reply to this message. Inspect and handle it directly in your own chat.'
      ]
  return { subject, body: body.join('\n') }
}

export function wakeBridge(run = execute, now = Date.now) {
  const cli = cliCommand()
  const options = { shell: false, timeout: 15_000, maxBuffer: 1024 * 1024 } as const
  let cache: Row[] = []
  let expires = 0
  let pending: Promise<Row[]> | undefined
  async function discover() {
    if (now() < expires) return cache
    pending ??= run(cli, ['worktree', 'ps', '--since', '7d', '--environment', 'local'], options)
      .then((output) => {
        cache = parseWorktrees(output)
        expires = now() + 60_000
        return cache
      })
      .finally(() => {
        pending = undefined
      })
    return pending
  }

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
    if (!req.workspace) return { kind: 'unmatched_workspace' }
    try {
      const owner = ownerFor(await discover(), req.workspace)
      if (!('bot' in owner)) return owner
      if (!current()) return { kind: 'stale' }
      // Another request can reserve a slot while both await the same discovery.
      const conflict = blocked()
      if (conflict) return conflict
      const time = now()
      const { subject, body } = message(req, req.workspace, time)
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
