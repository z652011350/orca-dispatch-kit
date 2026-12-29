import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { assess, limits, rank, statusChanged, toolFinished } from './health'
import { messages, resolveLocale, statusBar } from './i18n'
import { diagnostic } from './diagnostics'
import { writeClipboard } from './clipboard.mjs'
import { registerRouting } from './routing'
import type { Locale, Resolved, Snapshot, Store, Worker, WorkerView } from './protocol'

const KEY = 'tower.v1'
const MAX_WORKERS = 100
const MAX_ALERTS = 25
const CHAT = 'structured-agent-session-'

function identity(w: Worker) {
  return w.terminalId || w.paneKey || ''
}

function tag(id: string) {
  const uuid = id.match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i)
  return (uuid?.[0] ?? id.replace(/^.*[:/]/, '').replace(CHAT, '')).replace(/[^a-zA-Z0-9]/g, '').slice(0, 6)
}

function restore(data: JsonValue | null): Store {
  const value = data as
    | (Partial<Store> & {
        alerts?: { worker: string; sessionId: string | null; level: Resolved['level']; at: number }[]
      })
    | null
  if (!Array.isArray(value?.workers)) return { workers: [], resolved: [] }
  // Pane-only IDs have no authoritative startup inventory. Wait for a fresh status
  // before counting them again, without manufacturing a recovery for a closed pane.
  const previous = value.workers.filter((w) => w && identity(w))
  const workers = previous
    .filter(
      (w) =>
        w.terminalId &&
        Number.isFinite(w.lastActivity) &&
        Number.isInteger(w.failures) &&
        ['working', 'waiting', 'blocked'].includes(w.state) &&
        Object.hasOwn(rank, w.level)
    )
    .slice(0, MAX_WORKERS)
  const recovered = (row: Resolved) =>
    row && ['L1', 'L2', 'L3'].includes(row.level) && Number.isFinite(row.at)
  // v0.1 recorded escalations, including still-active ones. Never import those as recoveries.
  const resolved: Resolved[] = []
  if (Array.isArray(value.resolved)) {
    for (const a of value.resolved)
      if (
        recovered(a) &&
        typeof a.name === 'string' &&
        typeof a.tag === 'string' &&
        typeof a.runtime === 'string'
      )
        resolved.push(a)
  } else if (Array.isArray(value.alerts)) {
    for (const a of value.alerts) {
      if (
        !a ||
        typeof a.worker !== 'string' ||
        previous.some(
          (w) =>
            w.level !== 'working' &&
            (a.worker === identity(w) ||
              a.worker === w.paneKey ||
              (a.sessionId && w.sessionId === a.sessionId))
        )
      )
        continue
      const row = {
        level: a.level,
        at: a.at,
        name: '',
        tag: tag(a.sessionId || a.worker),
        runtime: a.worker.startsWith(CHAT) ? 'chat' : 'terminal'
      }
      if (recovered(row)) resolved.push(row)
    }
  }
  return { workers, resolved: resolved.slice(0, MAX_ALERTS) }
}

function workspaceLabel(name: string, branch?: string | null) {
  const folder = name.split(/[\\/]/).filter(Boolean).at(-1) || ''
  const label = folder && branch && branch !== folder ? folder + ' / ' + branch : folder || branch || ''
  return label.slice(0, 160)
}

function sameRun(a: Worker, b: Worker) {
  if (a.sessionId && b.sessionId && a.sessionId !== b.sessionId) return false
  if (a.terminalId && b.terminalId) return a.terminalId === b.terminalId
  return !!a.paneKey && a.paneKey === b.paneKey
}

let shutdown: (() => Promise<void>) | undefined
export function deactivate() {
  return shutdown?.()
}

export default async function activate(orca: OrcaWorkerApi) {
  const names = new Map<string, string>()
  // Titles may contain prompts. Retain them in memory only, never in resolved rows.
  const titles = new Map<string, string>()
  const agents = new Map<string, string>()
  const store = restore(await orca.storage.get(KEY))
  let settings = await orca.settings.get()
  let native: Locale = (await orca.storage.get('tower.locale')) === 'zh-CN' ? 'zh-CN' : 'en'
  const locale = (): Locale => resolveLocale(settings.language, native)
  let warning: Snapshot['warning'] = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let lastBar = ''
  let snapshot: Snapshot
  let queue = Promise.resolve()

  function label(w: Worker) {
    const chat = w.paneKey?.startsWith(CHAT) || w.terminalId?.startsWith(CHAT)
    const agent = agents.get(identity(w))
    return {
      name: names.get(w.workspaceListId ?? '') || names.get(w.workspaceId ?? '') || '',
      tag: tag(w.sessionId || (chat && w.paneKey) || identity(w)),
      runtime: chat ? 'chat' : agent && /^[\w.-]{1,18}$/.test(agent) ? agent : 'terminal'
    }
  }

  // Reconcile cached terminals at startup. A failed or partial scan must not erase them.
  async function seed() {
    const { workspaces, truncated, statusTruncated } = await orca.host.call('workspace.list', {
      includeStatus: true
    })
    for (const w of workspaces) names.set(w.id, workspaceLabel(w.name || w.path, w.branch))
    if (!truncated) {
      store.workers = store.workers.filter((w) => !w.workspaceListId || names.has(w.workspaceListId))
    }
    const targets = workspaces.filter(
      ({ id, status }) =>
        !status ||
        status.state === 'working' ||
        status.state === 'permission' ||
        store.workers.some((w) => w.workspaceListId === id)
    )
    if (truncated || statusTruncated || targets.length > 20) warning = 'partial'
    for (const { id } of targets.slice(0, 20)) {
      try {
        const { agents: list } = await orca.host.call('agents.list', { workspaceId: id })
        const live = new Set(list.map((a) => a.terminalId))
        store.workers = store.workers.filter(
          (w) => w.workspaceListId !== id || !w.terminalId || live.has(w.terminalId)
        )
        for (const a of list) {
          if (!a.terminalId) continue
          if (a.agent) agents.set(a.terminalId, a.agent)
          if (a.title && a.state !== 'done') titles.set(a.terminalId, a.title.slice(0, 100))
          statusChanged(store, {
            workspaceId: null,
            workspaceListId: id,
            paneKey: '',
            terminalId: a.terminalId,
            sessionId: a.sessionId ?? undefined,
            state: a.state,
            receivedAt: Date.now(),
            mainAgent: { state: a.state, stateStartedAt: a.stateStartedAt }
          })
        }
      } catch {
        warning = 'unavailable'
      }
    }
  }

  async function publish(previous: { worker: Worker; info: ReturnType<typeof label> }[]) {
    clearTimeout(timer)
    const now = Date.now()
    const limit = limits(settings)
    const counts = { working: 0, L1: 0, L2: 0, L3: 0 }
    let next = Infinity
    let notify = false
    const workers: WorkerView[] = []
    const overflow = store.workers.length > MAX_WORKERS
    if (overflow) {
      store.workers.sort((a, b) => b.lastActivity - a.lastActivity)
      store.workers.length = MAX_WORKERS
      warning = 'capped'
    }
    for (const worker of store.workers) {
      const result = assess(worker, now, limit)
      next = Math.min(next, result.next)
      counts[result.level]++
      if (result.level === 'L3' && worker.level !== 'L3') notify = true
      worker.level = result.level
      const info = label(worker)
      const title = titles.get(identity(worker))
      if (
        !info.name &&
        title &&
        title !== identity(worker) &&
        title !== worker.paneKey &&
        title !== worker.sessionId &&
        !title.includes(CHAT)
      )
        info.name = title
      workers.push({ ...worker, ...info, trigger: result.trigger })
    }
    // Escalation and de-escalation within one ongoing incident are not recoveries.
    for (const { worker, info } of previous) {
      const live = workers.find((w) => sameRun(worker, w))
      if (worker.level === 'working' || (live ? live.level !== 'working' : overflow)) continue
      store.resolved.unshift({ ...info, name: info.name || label(worker).name, level: worker.level, at: now })
    }
    store.resolved.length = Math.min(MAX_ALERTS, store.resolved.length)
    if (Number.isFinite(next) && !stopped) {
      timer = setTimeout(() => void enqueue(() => {}), Math.max(1, next - now))
      const handle = timer as unknown as { unref?: () => void }
      handle.unref?.()
    }

    const bar = statusBar(counts, locale())
    if (bar.tooltip !== lastBar) {
      try {
        await orca.host.call('statusBar.update', bar)
        lastBar = bar.tooltip
      } catch {
        orca.log('Status bar unavailable')
      }
    }
    if (notify && settings.notifyOwner === true) {
      const t = messages[locale()]
      await orca.host
        .call('notifications.show', { title: t.notification, body: t.notificationBody })
        .catch(() => orca.log('Notification unavailable'))
    }
    let saveError = false
    try {
      await orca.storage.set(KEY, store)
    } catch {
      saveError = true
    }
    const active = new Set(store.workers.map(identity))
    for (const map of [titles, agents]) for (const key of map.keys()) if (!active.has(key)) map.delete(key)
    snapshot = {
      workers: workers.sort((a, b) => rank[b.level] - rank[a.level] || b.lastActivity - a.lastActivity),
      resolved: [...store.resolved],
      limits: limit,
      counts,
      warning: saveError ? 'storage' : warning
    }
    orca.panels.post('tower.changed', snapshot)
  }

  function enqueue(change: () => void | Promise<void>) {
    queue = queue
      .then(async () => {
        const previous = store.workers
          .filter((w) => w.level !== 'working')
          .map((w) => ({ worker: { ...w }, info: label(w) }))
        await change()
        await publish(previous)
      })
      .catch(() => orca.log('Health update failed'))
    return queue
  }

  orca.events.on('agent.status.changed', (event) =>
    enqueue(() => {
      const accepted = statusChanged(store, event)
      if (!accepted) return
      const id = identity(accepted.worker)
      if (accepted.replaced) {
        titles.delete(id)
        agents.delete(id)
      }
      if (event.title) titles.set(id, event.title.slice(0, 100))
    })
  )
  orca.hooks.on('agent.tool.after', (event) => {
    const now = Date.now()
    return enqueue(() => {
      toolFinished(store, event, now)
      if (event.terminalId) agents.set(event.terminalId, event.agent)
    })
  })
  orca.events.on('workspace.created', (event) =>
    enqueue(() => {
      const name = workspaceLabel(event.path, event.branch)
      names.set(event.workspaceListId ?? event.workspaceId, name)
      names.set(event.workspaceId, name)
    })
  )
  orca.events.on('workspace.removed', (event) =>
    enqueue(() => {
      const id = event.workspaceListId ?? event.workspaceId
      names.delete(id)
      names.delete(event.workspaceId)
      store.workers = store.workers.filter(
        (w) => w.workspaceId !== event.workspaceId && w.workspaceListId !== id
      )
    })
  )
  orca.settings.onDidChange(
    () =>
      void enqueue(async () => {
        settings = await orca.settings.get()
      })
  )
  orca.panels.handle('watchtower.setLocale', async ({ locale: requested }) => {
    if (requested !== 'zh-CN' && requested !== 'en') throw new Error('Invalid locale')
    await enqueue(async () => {
      settings = await orca.settings.get()
      if (settings.language === 'auto' || !settings.language) {
        native = requested
        await orca.storage.set('tower.locale', native).catch(() => orca.log('Locale cache unavailable'))
      }
    })
    return { locale: locale() }
  })
  orca.panels.handle('tower.snapshot', async () => {
    await queue
    return snapshot
  })
  orca.panels.handle('tower.clearResolved', async () => {
    await enqueue(() => {
      store.resolved = []
    })
    return snapshot
  })
  orca.panels.handle('sessions.list', async (_, { signal }) => {
    const { sessions, truncated } = await orca.host.call('agent.listSessions', { limit: 50 }, { signal })
    return {
      sessions: sessions.map(({ sessionId, agent, title, updatedAt, running, branch }) => ({
        sessionId,
        agent,
        title: title.slice(0, 240),
        updatedAt,
        running,
        branch
      })),
      truncated
    }
  })
  orca.panels.handle('diagnostic.copy', (input) => {
    const command = diagnostic(input, locale())
    return { command, copied: writeClipboard(command) }
  })
  registerRouting(orca, locale)
  shutdown = async () => {
    stopped = true
    clearTimeout(timer)
    await queue
  }
  await enqueue(async () => {
    try {
      await seed()
    } catch {
      warning = 'scan'
    }
  })
}
