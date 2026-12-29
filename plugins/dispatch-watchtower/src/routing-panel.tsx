import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  CodeView,
  Heading,
  IconButton,
  Input,
  KeyValue,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Switch,
  Text,
  Textarea
} from 'orca'
import { describeRoute, routingSummary, type Words } from './i18n'
import type { RoutingData } from './protocol'
import {
  agents,
  efforts,
  slots,
  tiers,
  validModel,
  validRouting,
  type Route,
  type RoutingConfig,
  type Slot,
  type SlotConfig
} from './routing-schema'

const data = atom<RoutingData | null>(null)
const draft = atom<RoutingConfig | null>(null)
const editing = atom<Slot | null>(null)
const busy = atom(false)
const confirm = atom<'reset' | 'reload' | null>(null)
const message = atom<
  | 'loadRoutingError'
  | 'conflictError'
  | 'saveError'
  | 'mirrorError'
  | 'saved'
  | 'resetDone'
  | 'copied'
  | 'manual'
  | 'copyError'
  | null
>(null)

const options = (items: readonly string[]) => items.map((value) => ({ value, label: value }))

export async function loadRouting(force = false) {
  if (read(busy) || (!force && read(draft))) return
  set(busy, true)
  set(confirm, null)
  set(message, null)
  try {
    const result = await plugin.request('watchtower.getRouting')
    set(data, result)
    set(draft, null)
  } catch {
    set(message, 'loadRoutingError')
  } finally {
    set(busy, false)
  }
}

async function commit(reset: boolean) {
  const previous = read(data)?.config
  const config = read(draft) ?? previous
  if (read(busy) || (!reset && (!config || !previous))) return
  set(confirm, null)
  set(busy, true)
  try {
    const result = reset
      ? await plugin.request('watchtower.resetRouting')
      : await plugin.request('watchtower.saveRouting', { config: config!, previous: previous! })
    set(data, result)
    set(draft, null)
    set(message, !result.mirrored ? 'mirrorError' : reset ? 'resetDone' : 'saved')
  } catch (error) {
    set(message, (error as { code?: string })?.code === 'conflict' ? 'conflictError' : 'saveError')
  } finally {
    set(busy, false)
  }
}

async function copySummary(config: RoutingConfig) {
  try {
    const result = await plugin.request('watchtower.copyRouting', config)
    set(message, result.copied ? 'copied' : 'manual')
  } catch {
    set(message, 'copyError')
  }
}

function change(id: Slot, patch: Partial<SlotConfig>) {
  const config = read(draft) ?? read(data)?.config
  if (!config || read(busy)) return
  set(confirm, null)
  set(message, null)
  set(draft, { ...config, slots: { ...config.slots, [id]: { ...config.slots[id], ...patch } } })
}

function RouteFields({
  t,
  id,
  role,
  route,
  models
}: {
  t: Words
  id: Slot
  role: 'primary' | 'fallback'
  route: Route
  models: string[]
}) {
  function patch(fields: Partial<Route>) {
    change(id, { [role]: { ...route, ...fields } })
  }
  const label = (field: string) => t[role] + ' · ' + field
  return (
    <Box gap="xs">
      <Box columns={2} gap="sm">
        <Select
          label={label(t.agent)}
          value={route.agent}
          options={options(agents)}
          onChange={(agent) => patch({ agent: agent as Route['agent'], model: '' })}
        />
        <Select
          label={label(t.effort)}
          value={route.effort}
          options={efforts.map((value) => ({ value, label: t.effortLabels[value] }))}
          onChange={(effort) => patch({ effort: effort as Route['effort'] })}
        />
      </Box>
      <Input
        label={label(t.model)}
        value={route.model}
        maxLength={200}
        placeholder={t.defaultModel}
        invalid={!!route.model && !validModel(route.model)}
        onChange={(model) => patch({ model })}
      />
      {route.agent === 'pi' && models.length > 0 && (
        <Select
          label={label(t.pick)}
          placeholder={t.pick}
          options={options(models)}
          value={models.includes(route.model) ? route.model : undefined}
          onChange={(model) => patch({ model })}
        />
      )}
    </Box>
  )
}

function Actions({ t, config }: { t: Words; config: RoutingConfig | null }) {
  const mode = read(confirm)
  const valid = validRouting(config)
  const disabled = read(busy) || !valid
  const status = read(message)
  return (
    <Stack gap="xs">
      {config && !valid && (
        <Text tone="warning" size="xs">
          {t.invalidDraft}
        </Text>
      )}
      {mode ? (
        <Callout tone="warning" title={mode === 'reset' ? t.confirmReset : t.discard}>
          <Row wrap gap="xs">
            <Button
              size="xs"
              variant="outline"
              tone="danger"
              onPress={() => (mode === 'reset' ? commit(true) : loadRouting(true))}
            >
              {mode === 'reset' ? t.confirm : t.confirmReload}
            </Button>
            <Button size="xs" variant="ghost" onPress={() => set(confirm, null)}>
              {t.cancel}
            </Button>
          </Row>
        </Callout>
      ) : (
        <Row wrap gap="xs">
          {config && (
            <Button size="xs" disabled={disabled} onPress={() => commit(false)}>
              {t.save}
            </Button>
          )}
          <Button size="xs" variant="outline" disabled={read(busy)} onPress={() => set(confirm, 'reset')}>
            {t.reset}
          </Button>
          {config && (
            <Button
              size="xs"
              variant="ghost"
              icon="copy"
              disabled={disabled}
              onPress={() => copySummary(config)}
            >
              {t.copySummary}
            </Button>
          )}
        </Row>
      )}
      {status && (
        <Text size="xs" tone={status.endsWith('Error') ? 'warning' : 'neutral'}>
          {t[status]}
        </Text>
      )}
      {status === 'manual' && config && <CodeView code={routingSummary(t, config)} wrap />}
    </Stack>
  )
}

function SlotCard({
  t,
  id,
  config,
  models
}: {
  t: Words
  id: Slot
  config: RoutingConfig
  models: string[]
}) {
  const item = config.slots[id]
  const open = read(editing) === id
  return (
    <Box minWidth={0} border={open ? 'accent' : true} background="card" padding="sm" gap="sm" radius="md">
      <Box direction="row" align="center" gap="xs">
        <Box grow minWidth={0}>
          <Text truncate weight="semibold">
            {id + ' · ' + t.slot[id]}
          </Text>
        </Box>
        <Button
          size="xs"
          variant="ghost"
          icon={open ? 'collapse' : 'edit'}
          onPress={() => {
            set(confirm, null)
            set(editing, open ? null : id)
          }}
        >
          {(open ? t.close : t.edit) + ' ' + id}
        </Button>
      </Box>
      <Row wrap gap="xs">
        <Badge tone={item.enabled ? 'success' : 'neutral'}>{item.enabled ? t.enabled : t.disabled}</Badge>
        {item.tiers.map((tier) => (
          <Badge key={tier}>{tier}</Badge>
        ))}
      </Row>
      {open ? (
        <Stack gap="sm">
          <Switch label={t.enabled} checked={item.enabled} onChange={(enabled) => change(id, { enabled })} />
          <Text size="sm" weight="medium">
            {t.tiers}
          </Text>
          <Row wrap gap="sm">
            {tiers.map((tier) => (
              <Checkbox
                key={tier}
                label={tier}
                checked={item.tiers.includes(tier)}
                onChange={(checked) =>
                  change(id, { tiers: tiers.filter((v) => (v === tier ? checked : item.tiers.includes(v))) })
                }
              />
            ))}
          </Row>
          <RouteFields t={t} id={id} role="primary" route={item.primary} models={models} />
          <RouteFields t={t} id={id} role="fallback" route={item.fallback} models={models} />
          <Textarea
            label={t.notes}
            value={item.notes}
            maxLength={500}
            rows={2}
            onChange={(notes) => change(id, { notes })}
          />
          <Actions t={t} config={config} />
        </Stack>
      ) : (
        <Stack gap="xs">
          <Text size="xs" truncate>
            {t.primary + ' · ' + describeRoute(t, item.primary)}
          </Text>
          <Text size="xs" truncate muted>
            {t.fallback + ' · ' + describeRoute(t, item.fallback)}
          </Text>
        </Stack>
      )}
    </Box>
  )
}

export function Routing({ t }: { t: Words }) {
  const state = read(data)
  const config = read(draft) ?? state?.config
  return (
    <Stack gap="sm">
      <Row align="center" justify="between">
        <Heading level={2}>{t.routingHeading}</Heading>
        <IconButton
          icon="refresh"
          label={t.reload}
          variant="ghost"
          disabled={read(busy)}
          onPress={() => (read(draft) ? set(confirm, 'reload') : loadRouting(true))}
        />
      </Row>
      {state && <KeyValue items={[{ label: t.path, value: state.path, code: true }]} />}
      {read(message) === 'loadRoutingError' && <Callout tone="warning">{t.loadRoutingError}</Callout>}
      {read(busy) && <Spinner label={t.routingLoading} />}
      {state && !state.saved && (
        <Text size="xs" muted>
          {t.defaults}
        </Text>
      )}
      {read(draft) && (
        <Text size="xs" tone="warning">
          {t.dirty}
        </Text>
      )}
      {state && !config && <Callout tone="warning">{t.invalid}</Callout>}
      {state && (!config || !read(editing)) && <Actions t={t} config={config ?? null} />}
      {state &&
        config &&
        slots.map((id) => <SlotCard key={id} t={t} id={id} config={config} models={state.models} />)}
    </Stack>
  )
}
