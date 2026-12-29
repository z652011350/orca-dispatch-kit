import type { OrcaWorkerApi } from 'orca/worker'
import type { Worker } from './protocol'

function rows(value: unknown, key: string): Record<string, unknown>[] {
  if (!value || typeof value !== 'object') return []
  const data = value as Record<string, unknown>
  const list = Array.isArray(value) ? value : (data[key] ?? (data.result as Record<string, unknown>)?.[key])
  return Array.isArray(list) ? list.filter((row) => row && typeof row === 'object') : []
}

function timestamp(value: unknown) {
  if (typeof value === 'string') {
    const time = value.trim()
    if (/^\d+(\.\d+)?$/.test(time)) value = Number(time)
    else if (/^\d{4}-\d\d-\d\dT/.test(time)) return Date.parse(time)
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return value >= 1e9 && value < 1e11 ? value * 1000 : value
}

// Only at an idle boundary. Share the history read and each workspace lookup
// across candidates. A missing producer must never veto a real alert.
export async function refreshActivity(orca: OrcaWorkerApi, candidates: Worker[]) {
  if (!candidates.length) return
  const signal = AbortSignal.timeout(2000)
  const groups = new Map<string, Worker[]>()
  const advance = (w: Worker, value: unknown) => {
    const time = timestamp(value)
    if (time > w.lastActivity && time <= Date.now()) w.lastActivity = time
  }
  for (const w of candidates) {
    const id = w.workspaceListId || w.workspaceId
    if (!id) continue
    const group = groups.get(id)
    if (group) group.push(w)
    else groups.set(id, [w])
  }
  async function sessions() {
    const result = await orca.host.call('agent.listSessions', { limit: 50 }, { signal })
    for (const row of rows(result, 'sessions')) {
      for (const w of candidates) {
        if (w.sessionId && row.sessionId === w.sessionId) advance(w, row.updatedAt)
      }
    }
  }
  async function agents(workspaceId: string, workers: Worker[]) {
    const result = await orca.host.call('agents.list', { workspaceId }, { signal })
    for (const row of rows(result, 'agents')) {
      for (const w of workers) {
        if (w.sessionId && row.sessionId && w.sessionId !== row.sessionId) continue
        const sameSession = w.sessionId && w.sessionId === row.sessionId
        const sameTerminal = w.terminalId && w.terminalId === row.terminalId
        if (!sameSession && !sameTerminal) continue
        advance(w, row.stateStartedAt)
        advance(w, row.updatedAt)
      }
    }
  }
  await Promise.allSettled([sessions(), ...Array.from(groups, ([id, list]) => agents(id, list))])
}
