export const slots = ['S1', 'S2', 'S3', 'S4', 'S5'] as const
export const tiers = ['T0', 'T1', 'T2', 'T3', 'T4'] as const
export const agents = ['antigravity', 'codex', 'pi', 'claude'] as const
export const efforts = ['low', 'medium', 'high', 'xhigh', 'ultra', 'max'] as const
export type Slot = (typeof slots)[number]
export type Route = {
  agent: (typeof agents)[number]
  model: string
  effort: (typeof efforts)[number]
}
export type SlotConfig = {
  enabled: boolean
  tiers: (typeof tiers)[number][]
  primary: Route
  fallback: Route
  notes: string
}
export type RoutingConfig = { version: 1; slots: Record<Slot, SlotConfig> }

function route(agent: Route['agent'], effort: Route['effort']): Route {
  return { agent, model: '', effort }
}
function slot(tiers: SlotConfig['tiers'], primary: Route, fallback: Route): SlotConfig {
  return { enabled: true, tiers, primary, fallback, notes: '' }
}

// An empty ID follows the agent default. No private provider aliases or pinned releases.
export function defaultRouting(): RoutingConfig {
  return {
    version: 1,
    slots: {
      S1: slot([...tiers], route('antigravity', 'high'), route('codex', 'high')),
      S2: slot(['T1', 'T2', 'T3'], route('codex', 'high'), route('pi', 'high')),
      S3: slot(['T0', 'T4'], route('pi', 'low'), route('antigravity', 'low')),
      S4: slot(['T2', 'T3'], route('antigravity', 'xhigh'), route('codex', 'high')),
      S5: slot(['T0', 'T1', 'T2'], route('antigravity', 'medium'), route('codex', 'medium'))
    }
  }
}

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

export function validModel(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:+\/-]{0,199}$/.test(id)
}

function validRoute(value: unknown) {
  return (
    exact(value, ['agent', 'model', 'effort']) &&
    agents.some((a) => a === value.agent) &&
    efforts.some((e) => e === value.effort) &&
    (value.model === '' || validModel(value.model))
  )
}

function validSlot(value: unknown) {
  return (
    exact(value, ['enabled', 'tiers', 'primary', 'fallback', 'notes']) &&
    typeof value.enabled === 'boolean' &&
    Array.isArray(value.tiers) &&
    value.tiers.length > 0 &&
    value.tiers.length <= tiers.length &&
    value.tiers.every((tier) => tiers.includes(tier)) &&
    new Set(value.tiers).size === value.tiers.length &&
    validRoute(value.primary) &&
    validRoute(value.fallback) &&
    typeof value.notes === 'string' &&
    [...value.notes].length <= 500 &&
    !/[\x00-\x08\x0b-\x1f\ud800-\udfff]/u.test(value.notes)
  )
}

export function validRouting(value: unknown): value is RoutingConfig {
  if (!exact(value, ['version', 'slots']) || value.version !== 1) return false
  const entries = value.slots
  return exact(entries, slots) && slots.every((key) => validSlot(entries[key]))
}
