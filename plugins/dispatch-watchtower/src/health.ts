import type { JsonValue, PluginEvents, PluginHooks } from 'orca/worker'
import type { Level, Limits, Store, Trigger, Worker } from './protocol'

type Status = PluginEvents['agent.status.changed']
type Tool = PluginHooks['agent.tool.after']['event']
export const rank = { working: 0, waiting: 1, L1: 2, L2: 3 }

export function limits(settings: Record<string, JsonValue>): Limits {
  function integer(value: JsonValue, max: number, fallback: number) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max
      ? value
      : fallback
  }
  return {
    failures: integer(settings.failureThreshold, 20, 2),
    idleMs: integer(settings.idleMinutes, 1440, 10) * 60_000
  }
}

// The hook has no normalized outcome. Never inspect command text, stderr or tool input.
function outcome(output: Tool['output']) {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return 'unknown'
  // An HTTP status can belong to a service under test. Only use explicit tool outcomes.
  const code = output.exitCode ?? output.exit_code
  const error = output.isError ?? output.is_error
  const ok = output.success ?? output.ok
  if (
    error === true ||
    ok === false ||
    output.error === true ||
    (typeof output.error === 'string' && output.error.length > 0) ||
    (typeof code === 'number' && code !== 0)
  )
    return 'failure'
  if (code === 0 || error === false || ok === true) return 'success'
  return 'unknown'
}

function fresh(at: number): Worker {
  return {
    paneKey: null,
    terminalId: null,
    workspaceId: null,
    workspaceListId: null,
    sessionId: null,
    state: 'working',
    stateStartedAt: at,
    lastActivity: at,
    failures: 0,
    level: 'working'
  }
}

export function statusChanged(store: Store, event: Status) {
  const workers = store.workers
  const terminal = workers.find((w) => event.terminalId && w.terminalId === event.terminalId)
  const pane = workers.find((w) => event.paneKey && w.paneKey === event.paneKey)
  const current = terminal ?? pane
  if (current?.paneKey && event.receivedAt < current.stateStartedAt) return
  if (
    event.state === 'done' &&
    event.sessionId &&
    current?.sessionId &&
    event.sessionId !== current.sessionId
  )
    return
  // A pane-only status and an independent hook can arrive before Orca links their IDs.
  if (terminal && pane && pane !== terminal) {
    if (!pane.terminalId && (!pane.sessionId || !event.sessionId || pane.sessionId === event.sessionId)) {
      terminal.sessionId ??= pane.sessionId
      terminal.workspaceListId ??= pane.workspaceListId
      terminal.lastActivity = Math.max(terminal.lastActivity, pane.lastActivity)
      if (pane.wake) terminal.wake ??= pane.wake
    }
    workers.splice(workers.indexOf(pane), 1)
  }
  if (event.state === 'done') {
    if (current) workers.splice(workers.indexOf(current), 1)
    return
  }

  const started = event.mainAgent?.stateStartedAt ?? event.receivedAt
  const worker = current ?? fresh(started)
  if (!current) workers.push(worker)
  const newTerminal = event.terminalId && worker.terminalId && worker.terminalId !== event.terminalId
  const newSession = event.sessionId && worker.sessionId && worker.sessionId !== event.sessionId
  if (newTerminal) Object.assign(worker, fresh(started))
  if (newTerminal || newSession || (worker.state !== 'working' && event.state === 'working')) {
    if (newTerminal || newSession) delete worker.wake
    delete worker.failureSince
    worker.failures = 0
    worker.level = 'working'
    worker.lastActivity = started
  }
  worker.terminalId = event.terminalId ?? worker.terminalId
  worker.paneKey = event.paneKey || worker.paneKey
  worker.workspaceId = event.workspaceId ?? worker.workspaceId
  worker.workspaceListId = event.workspaceListId ?? worker.workspaceListId
  worker.sessionId = event.sessionId ?? worker.sessionId
  worker.state = event.state
  worker.stateStartedAt = started
  worker.lastActivity = Math.max(started, worker.lastActivity)
  return { worker, replaced: !!(newTerminal || newSession) }
}

export function toolFinished(store: Store, event: Tool, now: number) {
  // No pane key on this hook. Guessing by workspace would combine unrelated workers.
  if (!event.terminalId) return
  let worker = store.workers.find((w) => w.terminalId === event.terminalId)
  if (!worker) {
    worker = fresh(now)
    worker.terminalId = event.terminalId
    store.workers.push(worker)
  }
  worker.workspaceId = event.workspaceId ?? worker.workspaceId
  worker.lastActivity = Math.max(worker.lastActivity, now)
  const result = outcome(event.output)
  if (result === 'unknown') return
  worker.failures = result === 'failure' ? worker.failures + 1 : 0
  if (worker.failures) worker.failureSince ??= now
  else delete worker.failureSince
}

export function assess(
  worker: Worker,
  now: number,
  limit: Limits
): {
  level: Level
  trigger: Trigger
  next: number
} {
  if (worker.state === 'waiting' || worker.state === 'blocked') {
    return { level: 'waiting', trigger: 'human', next: Infinity }
  }
  const quiet = Math.max(0, now - worker.lastActivity)
  const failures = worker.failures / limit.failures
  const silence = quiet / limit.idleMs
  const score = Math.max(failures, silence)
  const level = score >= 2 ? 'L2' : score >= 1 ? 'L1' : 'working'
  const trigger = failures >= silence ? 'failures' : 'idle'
  // Wake once at the next possible transition, even with the sidebar closed.
  const next = level === 'L2' ? Infinity : worker.lastActivity + (level === 'L1' ? 2 : 1) * limit.idleMs
  return { level, trigger, next }
}
