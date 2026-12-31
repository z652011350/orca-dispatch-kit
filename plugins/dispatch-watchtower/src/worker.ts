import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import { assess, limits, rank, statusChanged, toolFinished } from './health'
import { messages, resolveLocale, statusBar } from './i18n'
import { diagnostic } from './diagnostics'
import { writeClipboard } from './clipboard.mjs'
import { registerRouting } from './routing'
import { refreshActivity } from './liveness'
import { execute } from './local-process.mjs'
import { CHAT, openTask } from './navigation'
import { quotaProbe } from './quota'
import { wakeBridge, type Workspace } from './wakeup'
import { isAlert, sameTarget, taskTarget } from './protocol'
import type { Locale, Resolved, Snapshot, Store, WakeLevel, WakeStatus, Worker, WorkerView } from './protocol'

const KEY = 'tower.v1'
const MAX_WORKERS = 100
const MAX_ALERTS = 25

function identity(w: Pick<Worker, 'terminalId' | 'paneKey'>) {
  return w.terminalId || w.paneKey || ''
}

function tag(id: string) {
  const uuid = id.match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i)
  return (uuid?.[0] ?? id.replace(/^.*[:/]/, '').replace(CHAT, '')).replace(/[^a-zA-Z0-9]/g, '').slice(0, 6)
}

function restore(data: JsonValue | null, dormant: Map<string, Worker>): Store {
  type StoredWorker = Omit<Worker, 'level'> & { level: Worker['level'] | 'L3'; outage?: boolean }
  const value = data as {
    workers?: StoredWorker[]
    resolved?: Resolved[]
    alerts?: { worker: string; sessionId: string | null; level: Resolved['level']; at: number }[]
  } | null
  if (!Array.isArray(value?.workers)) return { workers: [], resolved: [] }
  // Pane-only IDs have no authoritative startup inventory. Wait for a fresh status
  // before counting them again, without manufacturing a recovery for a closed pane.
  const previous = value.workers.filter((w) => w && identity(w))
  const valid = previous
    .filter(
      (w) =>
        Number.isFinite(w.lastActivity) &&
        Number.isInteger(w.failures) &&
        ['working', 'waiting', 'blocked'].includes(w.state) &&
        (Object.hasOwn(rank, w.level) || w.level === 'L3')
    )
    .slice(0, MAX_WORKERS)
    .map(({ outage, level, ...w }): Worker => {
      // Discard the old HTTP heuristic. Only the live state can indicate a prompt.
      if (level === 'L3') {
        delete w.wake
        level = w.state === 'working' ? 'working' : 'waiting'
      }
      return { ...w, level }
    })
  for (const w of valid) {
    if (w.wake?.status.kind === 'pending') w.wake.status = { kind: 'error' }
    if (!w.terminalId && w.paneKey && w.wake) dormant.set(w.paneKey, w)
  }
  const workers = valid.filter((w) => w.terminalId)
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

// Recovery ends the incident and invalidates in-flight lookups. The same
// terminal/session still owes the remainder of each level's cooldown.
function cooldownOnly(w: Worker) {
  const last = w.wake?.last
  if (last && (last.L1 !== undefined || last.L2 !== undefined))
    return { count: 0, last, status: { kind: 'not_sent' as const } }
}

let shutdown: (() => Promise<void>) | undefined
export function deactivate() {
  return shutdown?.()
}

export default async function activate(orca: OrcaWorkerApi, run = execute) {
  const spaces = new Map<string, Workspace>()
  const wake = wakeBridge(run)
  const quota = quotaProbe(run)
  // Titles may contain prompts. Retain them in memory only, never in resolved rows.
  const titles = new Map<string, string>()
  const agents = new Map<string, string>()
  const dormant = new Map<string, Worker>()
  const store = restore(await orca.storage.get(KEY), dormant)
  let settings = await orca.settings.get()
  let native: Locale = (await orca.storage.get('tower.locale')) === 'zh-CN' ? 'zh-CN' : 'en'
  const locale = (): Locale => resolveLocale(settings.language, native)
  let warning: Snapshot['warning'] = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let lastBar = ''
  let snapshot: Snapshot
  let queue = Promise.resolve()

  function persist() {
    const workers = [...store.workers, ...dormant.values()].slice(0, MAX_WORKERS)
    return orca.storage.set(KEY, { workers, resolved: store.resolved })
  }

  function workspace(w: Worker) {
    return spaces.get(w.workspaceListId ?? w.workspaceId ?? '')
  }

  function label(w: Worker) {
    const space = workspace(w)
    const chat = w.paneKey?.startsWith(CHAT) || w.terminalId?.startsWith(CHAT)
    const agent = agents.get(identity(w))
    return {
      name: space ? workspaceLabel(space.name || space.path, space.branch) : '',
      tag: tag(w.sessionId || (chat && w.paneKey) || identity(w)),
      runtime: chat ? 'chat' : agent && /^[\w.-]{1,18}$/.test(agent) ? agent : 'terminal'
    }
  }

  // Reconcile cached terminals at startup. A failed or partial scan must not erase them.
  async function seed() {
    const { workspaces, truncated, statusTruncated } = await orca.host.call('workspace.list', {
      includeStatus: true
    })
    for (const w of workspaces) spaces.set(w.id, w)
    if (!truncated) {
      store.workers = store.workers.filter((w) => !w.workspaceListId || spaces.has(w.workspaceListId))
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

  // Never await a child process in the event queue. Recovery, a new session
  // or escalation can invalidate a pending lookup before it sends.
  function startWake(w: Worker, level: WakeLevel, manual: boolean) {
    const pending: WakeStatus = { kind: 'pending' }
    const ledger = (w.wake ??= { count: 0, last: {}, status: pending })
    ledger.status = pending
    const space = workspace(w)
    const { terminalId, sessionId } = w
    const current = () =>
      !stopped &&
      store.workers.includes(w) &&
      w.level === level &&
      w.terminalId === terminalId &&
      w.sessionId === sessionId &&
      w.wake === ledger &&
      ledger.status === pending &&
      workspace(w) === space &&
      (manual || settings.autoWakeCoordinator === true)
    // Persist reservations in write order before dispatching. If the host
    // stops during delivery, restart must still honor the cap and cooldown.
    function reserve() {
      const saved = queue.then(async () => {
        if (current()) await persist()
      })
      queue = saved.catch(() => {})
      return saved
    }
    const failures = assess(w, Date.now(), limits(settings)).trigger === 'failures'
    return wake(
      {
        workspace: space,
        terminalId,
        level,
        locale: locale(),
        tag: label(w).tag,
        failures: w.failures,
        trigger: failures ? 'failures' : 'idle',
        since: failures ? (w.failureSince ?? w.lastActivity) : w.lastActivity,
        manual,
        enabled: settings.autoWakeCoordinator === true,
        cooldownMinutes: settings.wakeCooldownMinutes
      },
      ledger,
      current,
      reserve
    ).then(async (status) => {
      if (stopped || w.wake !== ledger || ledger.status !== pending) return { kind: 'stale' } as const
      await enqueue(() => {
        if (w.wake === ledger && ledger.status === pending) ledger.status = status
      })
      return status
    })
  }

  async function publish(previous: { worker: Worker; info: ReturnType<typeof label> }[]) {
    clearTimeout(timer)
    const now = Date.now()
    const limit = limits(settings)
    const counts = { working: 0, waiting: 0, L1: 0, L2: 0 }
    let next = Infinity
    let notify = false
    const workers: WorkerView[] = []
    const overflow = store.workers.length > MAX_WORKERS
    if (overflow) {
      store.workers.sort((a, b) => b.lastActivity - a.lastActivity)
      store.workers.length = MAX_WORKERS
      warning = 'capped'
    }
    const candidates = store.workers.filter((w) => {
      const { level, trigger } = assess(w, now, limit)
      return trigger === 'idle' && rank[level] > rank[w.level]
    })
    await refreshActivity(orca, candidates)
    for (const worker of store.workers) {
      const result = assess(worker, now, limit)
      next = Math.min(next, result.next)
      counts[result.level]++
      const raised = rank[result.level] > rank[worker.level]
      worker.level = result.level
      if (!isAlert(result.level)) {
        if (worker.wake && worker.wake.status.kind !== 'not_sent') {
          const retained = cooldownOnly(worker)
          if (retained) worker.wake = retained
          else delete worker.wake
        }
      } else if (raised) {
        if (result.level === 'L2') notify = true
        if (!stopped && settings.autoWakeCoordinator === true) void startWake(worker, result.level, false)
      }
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
      const view = { ...structuredClone(worker), ...info, trigger: result.trigger }
      if (!isAlert(result.level)) delete view.wake
      else {
        // An alert restored from a pre-bridge version must not cause a replay.
        if (
          !view.wake ||
          view.wake.status.kind === 'auto_wake_disabled' ||
          view.wake.status.kind === 'not_sent'
        ) {
          view.wake = {
            count: view.wake?.count ?? 0,
            last: view.wake?.last ?? {},
            status: { kind: settings.autoWakeCoordinator === true ? 'not_sent' : 'auto_wake_disabled' }
          }
        }
      }
      workers.push(view)
    }
    // Escalation and de-escalation within one ongoing incident are not recoveries.
    for (const { worker, info } of previous) {
      const live = workers.find((w) => sameRun(worker, w))
      if (!isAlert(worker.level) || (live ? isAlert(live.level) : overflow)) continue
      store.resolved.unshift({ ...info, name: info.name || label(worker).name, level: worker.level, at: now })
    }
    store.resolved.length = Math.min(MAX_ALERTS, store.resolved.length)
    if (Number.isFinite(next) && !stopped) {
      timer = setTimeout(() => void enqueue(() => {}), Math.max(1, next - Date.now()))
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
      await persist()
    } catch {
      saveError = true
    }
    const active = new Set(store.workers.map(identity))
    for (const map of [titles, agents]) for (const key of map.keys()) if (!active.has(key)) map.delete(key)
    snapshot = {
      workers: workers.sort((a, b) => rank[b.level] - rank[a.level] || b.lastActivity - a.lastActivity),
      resolved: [...store.resolved],
      limits: limit,
      alertSettings: {
        autoWakeCoordinator: settings.autoWakeCoordinator === true,
        notifyOwner: settings.notifyOwner === true
      },
      counts,
      warning: saveError ? 'storage' : warning
    }
    orca.panels.post('tower.changed', snapshot)
  }

  // A failed settings write must reject the request without blocking later events.
  function update(change: () => void | Promise<void>) {
    const pending = queue.then(async () => {
      const previous = store.workers
        .filter((w) => isAlert(w.level))
        .map((w) => ({ worker: { ...w }, info: label(w) }))
      await change()
      await publish(previous)
    })
    queue = pending.catch(() => {})
    return pending
  }

  function enqueue(change: () => void | Promise<void>) {
    return update(change).catch(() => orca.log('Health update failed'))
  }

  orca.events.on('agent.status.changed', (event) =>
    enqueue(() => {
      const prior = dormant.get(event.paneKey)
      dormant.delete(event.paneKey)
      const accepted = statusChanged(store, event)
      if (!accepted) return
      // Reattach the budget only after a fresh event identifies the same
      // pane, session and uninterrupted working interval.
      const w = accepted.worker
      if (prior && !w.wake && prior.sessionId === w.sessionId && !w.terminalId) {
        if (w.state === 'working' && prior.state === 'working' && prior.stateStartedAt === w.stateStartedAt) {
          w.wake = prior.wake
          w.level = prior.level
          w.lastActivity = Math.max(w.lastActivity, prior.lastActivity)
        } else {
          const retained = cooldownOnly(prior)
          if (retained) w.wake = retained
        }
      }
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
    enqueue(async () => {
      // The event has no host ID. Never infer locality from a path or display name.
      const id = event.workspaceListId ?? event.workspaceId
      const inventory = await orca.host
        .call('workspace.list', {}, { signal: AbortSignal.timeout(2000) })
        .catch(() => null)
      const space = inventory?.workspaces.find((w) => w.id === id && w.path === event.path) ?? {
        id,
        path: event.path,
        branch: event.branch,
        name: workspaceLabel(event.path)
      }
      spaces.set(id, space)
      spaces.set(event.workspaceId, space)
    })
  )
  orca.events.on('workspace.removed', (event) =>
    enqueue(() => {
      const id = event.workspaceListId ?? event.workspaceId
      spaces.delete(id)
      spaces.delete(event.workspaceId)
      for (const [key, w] of dormant) {
        if (w.workspaceId === event.workspaceId || w.workspaceListId === id) dormant.delete(key)
      }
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
  orca.panels.handle('tower.setAlertSetting', async (input) => {
    const key = input?.key
    if ((key !== 'autoWakeCoordinator' && key !== 'notifyOwner') || typeof input.value !== 'boolean')
      throw new Error('Invalid alert setting')
    const { value } = input
    await update(async () => {
      await orca.settings.set(key, value)
      settings = { ...settings, [key]: value }
    })
    return snapshot
  })
  orca.panels.handle('quota.get', () => quota())
  orca.panels.handle('quota.refresh', () => quota(true))
  orca.panels.handle('worker.open', async (input, { signal }) => {
    await queue
    const matches = store.workers.filter((w) => sameTarget(w, input))
    if (matches.length !== 1) return { kind: 'stale' as const }
    const worker = matches[0]
    const target = taskTarget(worker)
    // Never block health updates on CLI lookups. Recheck the original row before changing focus.
    const current = async () => {
      await queue
      return !stopped && !signal.aborted && store.workers.includes(worker) && sameTarget(worker, target)
    }
    return openTask(orca, run, target, current, signal)
  })
  orca.panels.handle('worker.wake', async (input) => {
    let result: Promise<WakeStatus> | undefined
    await enqueue(() => {
      const w = store.workers.find((row) => identity(row) === input?.key && row.sessionId === input.sessionId)
      if (!w || w.level !== input.level || !isAlert(w.level)) return
      if (w.wake?.status.kind === 'pending') result = Promise.resolve(w.wake.status)
      else result = startWake(w, w.level, true)
    })
    return result ?? { kind: 'stale' as const }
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
