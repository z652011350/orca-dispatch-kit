import { execute, isFile, quotaPaths } from './local-process.mjs'
import { quotaTtl, type Quota } from './protocol'

type Provider = Quota['providers'][number]

// Project known names and durations only. Even an error or a provider alias
// can contain local configuration. No raw strings from the probe cross RPC.
function windowLabel(name: unknown): Pick<Provider['windows'][number], 'group' | 'span'> {
  const label = typeof name === 'string' ? name : ''
  const group = /^Gemini Models · /i.test(label)
    ? 'Gemini'
    : /^Claude and GPT models · /i.test(label)
      ? 'Claude / GPT'
      : ''
  const tail = label.split(' · ').at(-1)?.toLowerCase() || ''
  const span =
    tail === 'five hour' ? '5h' : tail === 'weekly' ? 'week' : /^(week|\d{1,5}[dhm])$/.test(tail) ? tail : ''
  return { group, span }
}

export function parseQuota(raw: string, now: number): Quota {
  const report = JSON.parse(raw)
  const providers: Provider[] = []
  if (!Array.isArray(report?.channels) || !report.channels.length) throw new Error('Missing channels')
  const checkedAt = typeof report.checkedAt === 'string' ? Date.parse(report.checkedAt) : NaN
  const data: Quota = { checkedAt: Number.isFinite(checkedAt) ? checkedAt : now, state: 'ok', providers }
  for (const channel of report.channels) {
    const name =
      channel?.agent === 'antigravity'
        ? 'Antigravity'
        : channel?.agent === 'codex'
          ? 'Codex'
          : typeof channel?.agent === 'string' && /^pi(?: \(.*\))?$/.test(channel.agent)
            ? 'Pi'
            : null
    if (!name) {
      data.state = 'error'
      continue
    }
    let entry = providers.find((p) => p.name === name)
    if (!entry) {
      entry = { name, ok: true, windows: [] }
      providers.push(entry)
    }
    if (
      channel.ok !== true ||
      (name !== 'Pi' && (!Array.isArray(channel.windows) || !channel.windows.length))
    )
      entry.ok = false
    if (Array.isArray(channel.windows)) {
      for (const w of channel.windows) {
        const left = w?.leftPercent
        if (typeof left !== 'number' || !Number.isFinite(left) || left < 0 || left > 100) {
          entry.ok = false
          continue
        }
        entry.windows.push({ ...windowLabel(w.name), left })
      }
    }
    if (!entry.ok) data.state = 'error'
  }
  return data
}

export function quotaProbe(run = execute, exists = isFile, now = Date.now) {
  let cache: Quota | undefined
  let expires = 0
  let pending: Promise<Quota> | undefined
  async function check(): Promise<Quota> {
    try {
      const script = quotaPaths().find(exists)
      if (!script) return { checkedAt: now(), state: 'unavailable', providers: [] }
      const raw = await run('python3', [script, '--json'], {
        shell: false,
        timeout: 30_000,
        maxBuffer: 256 * 1024
      })
      return parseQuota(raw, now())
    } catch {
      return { checkedAt: now(), state: 'error', providers: [] }
    }
  }
  return async (force = false) => {
    if (pending) return pending
    if (!force && cache && now() < expires) return cache
    pending = check().then((result) => {
      cache = result
      expires = now() + quotaTtl(result.state)
      pending = undefined
      return result
    })
    return pending
  }
}
