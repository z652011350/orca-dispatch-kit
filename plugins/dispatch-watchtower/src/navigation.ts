import type { OrcaWorkerApi } from 'orca/worker'
import { cliCommand, execute } from './local-process.mjs'
import type { OpenResult, TaskTarget } from './protocol'

export const CHAT = 'structured-agent-session-'

type Place = {
  worktreeId: string
  hostId: string
  identity?: { key?: string }
  isArchived?: boolean
  agents?: { paneKey: string; orcaSessionId?: string; state: string }[]
  botHome?: boolean
  bot?: string
}

// A provider sessionId can differ from the Orca chat ID, including after /clear.
// Join the entire pane address and both workspace identifiers available on the event.
function locateChat(rows: Place[], w: TaskTarget, pane: string) {
  const spaces = rows.filter((r) => {
    if (!r?.worktreeId || r.hostId !== 'local' || r.isArchived) return false
    if (w.workspaceId && w.workspaceId !== r.worktreeId) return false
    return (
      !w.workspaceListId ||
      w.workspaceListId === r.worktreeId ||
      (!!r.identity?.key && w.workspaceListId === 'identity:' + r.identity.key)
    )
  })
  if (spaces.length !== 1) return
  const place = spaces[0]
  if (!Array.isArray(place.agents)) return
  const matches = place.agents.filter(
    (a) => a?.paneKey === pane || (!w.paneKey && a?.orcaSessionId && pane === CHAT + a.orcaSessionId)
  )
  if (matches.length !== 1 || !['working', 'waiting', 'blocked'].includes(matches[0].state)) return
  const id = matches[0].orcaSessionId
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id)) return
  return { place, id }
}

export async function openTask(
  orca: OrcaWorkerApi,
  run: typeof execute,
  w: TaskTarget,
  current: () => Promise<boolean>,
  signal: AbortSignal
): Promise<OpenResult> {
  const workspaceId = w.workspaceListId || w.workspaceId
  if (!workspaceId) return { kind: 'unavailable' }
  const pane = w.paneKey?.startsWith(CHAT) ? w.paneKey : w.terminalId?.startsWith(CHAT) ? w.terminalId : null

  // Keep previews, titles and raw errors out of panel responses and storage.
  async function local(args: string[]) {
    const raw = await run(cliCommand(), [...args, '--environment', 'local', '--json'], {
      shell: false,
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024
    })
    const data = JSON.parse(raw)
    if (data?.ok !== true || !data.result) throw new Error('Navigation unavailable')
    return data.result
  }

  try {
    if (!pane) {
      if (!w.terminalId) return { kind: 'unavailable' }
      const { agents } = await orca.host.call('agents.list', { workspaceId }, { signal })
      const live = agents.filter((a) => a.terminalId === w.terminalId)
      if (
        live.length !== 1 ||
        live[0].state === 'done' ||
        (w.sessionId && live[0].sessionId !== w.sessionId) ||
        !(await current())
      )
        return { kind: 'stale' }
      const { focused } = await orca.host.call('terminal.focus', { terminalId: w.terminalId }, { signal })
      return { kind: focused ? 'focused' : 'failed' }
    }

    const { worktrees } = await local(['worktree', 'ps', '--since', '7d'])
    const chat = locateChat(worktrees, w, pane)
    if (!chat || !(await current())) return { kind: 'stale' }
    const { place, id } = chat
    if (!place.botHome) {
      // The owning bot's chat belongs to a different workspace. Orca has no
      // public focus-by-chat action for a regular workspace.
      const { opened } = await orca.host.call('workspace.open', { workspaceId }, { signal })
      return opened ? { kind: 'workspace', chatId: id } : { kind: 'failed' }
    }

    const bot = place.bot
    if (typeof bot !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,63}$/.test(bot))
      return { kind: 'unavailable' }
    // "open" can also restore closed chats. Require a unique, still-open chat first.
    const list = await local(['bot', 'chats', '--bot', bot])
    const chats = list.chats.filter((c: { id: string }) => c?.id === id)
    if (list.bot !== bot || chats.length !== 1 || chats[0].closed !== false || !(await current()))
      return { kind: 'stale' }
    const result = await local(['bot', 'chats', 'open', 'chat:' + id, '--bot', bot, '--focus'])
    const focused = result.bot === bot && result.chatId === id && result.focused === true
    return { kind: focused ? 'focused' : 'failed' }
  } catch {
    return { kind: 'failed' }
  }
}
