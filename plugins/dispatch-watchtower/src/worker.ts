import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { assess, limits, rank, statusChanged, toolFinished } from './health'
import { diagnostic } from './diagnostics'
import { writeClipboard } from './clipboard.mjs'
import type { Alert, Snapshot, Store, Worker } from './protocol'

const KEY = 'tower.v1'
const MAX_WORKERS = 100
const MAX_ALERTS = 25

function restore(data: JsonValue | null): Store {
  const value = data as Partial<Store> | null
  if (!Array.isArray(value?.workers) || !Array.isArray(value.alerts)) return { workers: [], alerts: [] }
  return {
    workers: value.workers
      .filter(
        (w) =>
          w &&
          (w.terminalId || w.paneKey) &&
          Number.isFinite(w.lastActivity) &&
          Number.isInteger(w.failures) &&
          ['working', 'waiting', 'blocked'].includes(w.state)
      )
      .slice(0, MAX_WORKERS),
    alerts: value.alerts
      .filter(
        (a) =>
          a && ['L1', 'L2', 'L3'].includes(a.level) && Number.isFinite(a.at) && typeof a.reason === 'string'
      )
      .slice(0, MAX_ALERTS)
  }
}

let shutdown: (() => Promise<void>) | undefined
export function deactivate() {
  return shutdown?.()
}

export default async function activate(orca: OrcaWorkerApi) {
  const names = new Map<string, string>()
  // Display names can include prompts. Keep them out of the persisted health record.
  const titles = new Map<string, string>()
  const store = restore(await orca.storage.get(KEY))
  let settings = await orca.settings.get()
  let warning = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let lastBar = ''
  let snapshot: Snapshot
  let queue = Promise.resolve()

  // Reconcile cached terminals at startup. A failed or partial scan must not erase them.
  async function seed() {
    const { workspaces, truncated, statusTruncated } = await orca.host.call('workspace.list', {
      includeStatus: true
    })
    for (const workspace of workspaces) names.set(workspace.id, workspace.name)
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
    if (truncated || statusTruncated || targets.length > 20) warning = 'Partial workspace scan'
    for (const { id } of targets.slice(0, 20)) {
      try {
        const { agents } = await orca.host.call('agents.list', { workspaceId: id })
        const live = new Set(agents.map((a) => a.terminalId))
        store.workers = store.workers.filter(
          (w) => w.workspaceListId !== id || !w.terminalId || live.has(w.terminalId)
        )
        for (const a of agents) {
          if (!a.terminalId) continue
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
        warning = 'Some workspaces unavailable'
      }
    }
  }

  async function publish() {
    clearTimeout(timer)
    const now = Date.now()
    const limit = limits(settings)
    const counts = { working: 0, L1: 0, L2: 0, L3: 0 }
    let next = Infinity
    let notify = false
    if (store.workers.length > MAX_WORKERS) {
      store.workers.sort((a, b) => b.lastActivity - a.lastActivity)
      store.workers.length = MAX_WORKERS
      warning = 'Showing the 100 most recently active terminals'
    }
    for (const worker of store.workers) {
      const result = assess(worker, now, limit)
      next = Math.min(next, result.next)
      counts[result.level]++
      if (result.level !== 'working' && rank[result.level] > rank[worker.level]) {
        const alert: Alert = {
          level: result.level,
          at: now,
          worker: identity(worker),
          sessionId: worker.sessionId,
          reason: result.reason
        }
        store.alerts.unshift(alert)
        if (result.level === 'L3') notify = true
      }
      worker.level = result.level
    }
    store.alerts = store.alerts.slice(0, MAX_ALERTS)
    if (Number.isFinite(next) && !stopped) {
      timer = setTimeout(() => void enqueue(() => {}), Math.max(1, next - now))
      // Node should not stay alive solely for a timer in the test runner.
      const handle = timer as unknown as { unref?: () => void }
      handle.unref?.()
    }

    const text = `Working ${counts.working} · L1 ${counts.L1} · L2 ${counts.L2} · L3 ${counts.L3}`
    if (text !== lastBar) {
      try {
        await orca.host.call('statusBar.update', {
          id: 'health',
          text,
          tone: counts.L3 ? 'danger' : counts.L2 || counts.L1 ? 'warning' : 'neutral',
          tooltip: 'Terminal agents · L1 warning · L2 stalled · L3 needs a person'
        })
        lastBar = text
      } catch {
        orca.log('Status bar unavailable')
      }
    }
    if (notify && settings.notifyOwner === true) {
      await orca.host
        .call('notifications.show', {
          title: 'L3 · Decision needed',
          body: 'Review blocked agents in Control Tower.'
        })
        .catch(() => orca.log('Notification unavailable'))
    }
    let saveError = false
    try {
      await orca.storage.set(KEY, store)
    } catch {
      saveError = true
    }
    const active = new Set(store.workers.map(identity))
    for (const key of titles.keys()) if (!active.has(key)) titles.delete(key)
    snapshot = {
      workers: store.workers
        .map((w) => {
          const workspace = names.get(w.workspaceListId ?? w.workspaceId ?? '')
          const name = titles.get(identity(w)) ?? identity(w)
          return { ...w, name: workspace ? `${workspace} · ${name}` : name }
        })
        .sort((a, b) => rank[b.level] - rank[a.level] || b.lastActivity - a.lastActivity),
      alerts: [...store.alerts],
      counts,
      warning: saveError ? 'Unable to save health data' : warning
    }
    orca.panels.post('tower.changed', snapshot)
  }

  function identity(worker: Worker) {
    return worker.terminalId ?? worker.paneKey ?? 'Unknown pane'
  }

  // Serialize hooks, events, timers and settings so a slower storage write cannot win a race.
  function enqueue(change: () => void | Promise<void>) {
    queue = queue
      .then(change)
      .then(publish)
      .catch(() => orca.log('Health update failed'))
    return queue
  }

  orca.events.on('agent.status.changed', (event) =>
    enqueue(() => {
      statusChanged(store, event)
      const id = event.terminalId ?? event.paneKey
      if (event.title) titles.set(id, event.title.slice(0, 100))
    })
  )
  orca.hooks.on('agent.tool.after', (event) => {
    const now = Date.now()
    return enqueue(() => toolFinished(store, event, now))
  })
  orca.events.on('workspace.created', (event) =>
    enqueue(() => {
      names.set(event.workspaceListId ?? event.workspaceId, event.branch || 'Workspace')
    })
  )
  orca.events.on('workspace.removed', (event) =>
    enqueue(() => {
      const id = event.workspaceListId ?? event.workspaceId
      names.delete(id)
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
  orca.panels.handle('tower.snapshot', async () => {
    await queue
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
    const command = diagnostic(input)
    return { command, copied: writeClipboard(command) }
  })

  shutdown = async () => {
    stopped = true
    clearTimeout(timer)
    await queue
  }
  await enqueue(async () => {
    try {
      await seed()
    } catch {
      warning = 'Workspace scan unavailable'
    }
  })
}
