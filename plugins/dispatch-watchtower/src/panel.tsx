import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  CodeView,
  Collapsible,
  EmptyState,
  env,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  settings,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  type PanelContext,
  type Tone
} from 'orca'
import { messages, resolveLocale, triggerText, wakeText, type Words } from './i18n'
import { validSessionId } from './diagnostics'
import { isAlert, quotaTtl, sameTarget, taskTarget } from './protocol'
import { loadRouting, Routing } from './routing-panel'
import type {
  AlertSetting, Diagnostic, Inventory, Level, Locale, OpenResult, Quota, Snapshot, TaskTarget, WakeLevel, WorkerView
} from './protocol'

const tower = atom<Snapshot | null>(null)
const savingAlert = atom(false)
const alertError = atom<AlertSetting | null>(null)
const quota = atom<Quota | null>(null)
const checking = atom(false)
const wakeError = atom<{ key: string; level: WakeLevel; kind: 'error' | 'stale' } | null>(null)
const navigation = atom<{ target: TaskTarget; result: OpenResult | { kind: 'opening' } } | null>(null)
const loadError = atom(false)
const language = atom<Locale>(resolveLocale('auto', env.locale))
const languageError = atom(false)
const tab = atom('section', 'live', { persist: 'plugin' })
const history = atom<Inventory | null>(null)
const historyError = atom(false)
const query = atom('')
const stage = atom<Level | null>(null)
const shown = atom(10)
const clearError = atom(false)
const feedback = atom<{ key: string; message?: 'copied' | 'manual' | 'copyError'; command?: string } | null>(
  null
)

const tone: Record<Level, Tone> = { working: 'success', waiting: 'neutral', L1: 'warning', L2: 'danger' }
const stages: Level[] = ['working', 'waiting', 'L1', 'L2']
const words = () => messages[read(language)]

async function syncLanguage() {
  try {
    const setting = await settings.get('language')
    const locale = resolveLocale(setting, env.locale)
    if (locale !== read(language)) set(feedback, null)
    set(language, locale)
    if (!setting || setting === 'auto') await plugin.request('watchtower.setLocale', { locale })
    set(languageError, false)
  } catch {
    set(languageError, true)
  }
}

async function toggleLanguage() {
  const previous = read(language)
  const locale = previous === 'en' ? 'zh-CN' : 'en'
  set(language, locale)
  set(feedback, null)
  try {
    await settings.set('language', locale)
    set(languageError, false)
  } catch {
    set(language, previous)
    set(languageError, true)
  }
}

async function refresh() {
  set(loadError, false)
  const before = read(tower)
  try {
    const data = await plugin.request('tower.snapshot')
    if (read(tower) === before) set(tower, data)
  } catch {
    if (read(tower) === before) set(loadError, true)
  }
}

async function loadSessions() {
  set(historyError, false)
  set(history, null)
  try {
    set(history, await plugin.request('sessions.list'))
  } catch {
    set(historyError, true)
  }
}

async function loadQuota(force = false) {
  if (read(checking)) return
  set(checking, true)
  try {
    set(quota, await plugin.request(force ? 'quota.refresh' : 'quota.get', undefined, { timeoutMs: 35_000 }))
  } catch {
    set(quota, { state: 'error', checkedAt: Date.now(), providers: [] })
  } finally {
    set(checking, false)
  }
}

function selectTab(value: string) {
  set(tab, value)
  if (value === 'sessions') return loadSessions()
  void loadQuota()
  if (value === 'routing') return loadRouting()
}

function workerKey(w: WorkerView) {
  return w.sessionId || w.terminalId || w.paneKey || ''
}

function wakeSuperseded(data: Snapshot, key: string, level: WakeLevel) {
  const worker = data.workers.find((w) => workerKey(w) === key)
  const kind = worker?.wake?.status.kind
  return worker?.level !== level || (kind !== undefined && kind !== 'error' && kind !== 'stale')
}

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(
    plugin.on('tower.changed', (data) => {
      set(loadError, false)
      const issue = read(wakeError)
      if (issue && wakeSuperseded(data, issue.key, issue.level)) set(wakeError, null)
      const nav = read(navigation)
      if (nav && nav.result.kind !== 'opening' && !data.workers.some((w) => sameTarget(w, nav.target)))
        set(navigation, null)
      set(tower, data)
      const usage = read(quota)
      if (read(tab) !== 'sessions' && (!usage || Date.now() - usage.checkedAt >= quotaTtl(usage.state)))
        void loadQuota()
    }),
    settings.onDidChange(({ key }) => {
      if (key === 'language') void syncLanguage()
    })
  )
  void syncLanguage()
  void refresh()
  if (read(tab) !== 'sessions') void loadQuota()
  if (read(tab) === 'sessions') void loadSessions()
  if (read(tab) === 'routing') void loadRouting()
}

// Orca's RelativeTime always inherits the desktop language. On override use a
// compact timestamp that stays accurate even while this panel sees no events.
function Time({ at }: { at: number }) {
  const locale = read(language)
  if (env.locale.toLowerCase().startsWith(locale === 'en' ? 'en' : 'zh')) {
    return <RelativeTime at={at} format="short" muted />
  }
  const date = new Date(at)
  const day =
    date.toDateString() === new Date().toDateString() ? '' : date.getMonth() + 1 + '/' + date.getDate() + ' '
  const clock = [date.getHours(), date.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':')
  return (
    <Text size="xs" muted>
      {day + clock}
    </Text>
  )
}

async function copy(key: string, request: Diagnostic) {
  // A later copy or language change supersedes an in-flight response.
  const pending = { key }
  set(feedback, pending)
  try {
    const { command, copied } = await plugin.request('diagnostic.copy', request)
    if (read(feedback) !== pending) return
    set(feedback, copied ? { key, message: 'copied' } : { key, message: 'manual', command })
  } catch {
    if (read(feedback) === pending) set(feedback, { key, message: 'copyError' })
  }
}

function CopyFeedback({ target }: { target: string }) {
  const result = read(feedback)
  if (result?.key !== target || !result.message) return null
  return (
    <Stack gap="xs">
      <Text size="xs" muted>
        {words()[result.message]}
      </Text>
      {result.command && <CodeView code={result.command} wrap />}
    </Stack>
  )
}

function QuotaCard({ t }: { t: Words }) {
  const data = read(quota)
  return (
    <Box gap="xs" padding="sm" border radius="md" background="card" minWidth={0}>
      <Row align="center" justify="between" wrap>
        <Text weight="semibold">{t.quota}</Text>
        <Button
          size="xs"
          variant="ghost"
          icon="refresh"
          disabled={read(checking)}
          onPress={() => loadQuota(true)}
        >
          {t.quotaRefresh}
        </Button>
      </Row>
      {read(checking) && <Spinner label={t.quota} />}
      {data?.providers.map((p) => (
        <Row key={p.name} wrap gap="xs" align="center">
          <Text size="xs" weight="medium">
            {p.name}
          </Text>
          {!p.ok && <Badge tone="warning">{t.quotaFailed}</Badge>}
          {p.ok && !p.windows.length && (
            <Text size="xs" muted>
              {p.name === 'Pi' ? t.quotaReady : t.quotaEmpty}
            </Text>
          )}
          {p.windows.map(({ left, span, group }, index) => {
            const duration =
              span === 'week'
                ? t.week
                : span
                  ? span.slice(0, -1) + t.units[span.slice(-1) as keyof Words['units']]
                  : t.window(index + 1)
            return (
              <Badge key={String(index)} tone={left < 15 ? 'warning' : 'neutral'}>
                {(group ? group + ' · ' : '') + duration + ' ' + left + '%'}
              </Badge>
            )
          })}
        </Row>
      ))}
      {data?.state === 'unavailable' && (
        <Text size="xs" muted>
          {t.quotaMissing}
        </Text>
      )}
      {data?.state === 'error' && !data.providers.some((p) => !p.ok) && (
        <Text size="xs" tone="warning">
          {t.quotaFailed}
        </Text>
      )}
      {data && (
        <Row align="center" gap="xs">
          <Text size="xs" muted>
            {t.quotaTime}
          </Text>
          <Time at={data.checkedAt} />
        </Row>
      )}
    </Box>
  )
}

async function ping(w: WorkerView, key: string) {
  const level = w.level
  if (!isAlert(level)) return
  const before = read(tower)
  const showIssue = (kind: 'error' | 'stale') => {
    // A push can also arrive while the manual request is in flight.
    const latest = read(tower)
    if (latest && latest !== before && wakeSuperseded(latest, key, level)) return
    set(wakeError, { key, level, kind })
  }
  set(wakeError, null)
  try {
    const status = await plugin.request(
      'worker.wake',
      {
        key: w.terminalId || w.paneKey || '',
        sessionId: w.sessionId,
        level
      },
      { timeoutMs: 65_000 }
    )
    if (status.kind === 'stale') showIssue('stale')
  } catch {
    showIssue('error')
  }
}

async function openWorker(w: WorkerView) {
  if (read(navigation)?.result.kind === 'opening') return
  const target = taskTarget(w)
  set(navigation, { target, result: { kind: 'opening' } })
  try {
    const result = await plugin.request('worker.open', target)
    set(navigation, result.kind === 'focused' ? null : { target, result })
  } catch {
    set(navigation, { target, result: { kind: 'failed' } })
  }
}

function WorkerCard({ worker: w, limits }: { worker: WorkerView; limits: Snapshot['limits'] }) {
  const t = words()
  const key = workerKey(w)
  const level = w.level
  const alert = isAlert(level)
  const nav = read(navigation)
  const result = nav && sameTarget(w, nav.target) ? nav.result : null
  const worktreeChat = w.runtime === 'chat' && w.workspaceId?.includes('::')
  const action = worktreeChat ? t.openWorkspace : t.openTask
  const target = 'live:' + key
  const issue = read(wakeError)
  const wakeLine =
    issue?.key === key && issue.level === level ? t.wakeStatus[issue.kind] : w.wake && wakeText(t, w.wake)
  return (
    <Box border radius="md" background="card" minWidth={0} gap="none">
      <List label={action}>
        <ListItem onPress={() => openWorker(w)} disabled={nav?.result.kind === 'opening'}>
          <Box gap="sm" minWidth={0}>
            <Box direction="row" align="center" gap="sm">
              <Box grow minWidth={0}>
                <Text truncate={true} weight="semibold">
                  {w.name || t.worker}
                </Text>
              </Box>
              <Box shrink={false}>
                <Time at={w.lastActivity} />
              </Box>
            </Box>
            <Row align="center" gap="xs" wrap>
              <Badge>{w.runtime === 'chat' ? t.chat : w.runtime === 'terminal' ? t.terminal : w.runtime}</Badge>
              {w.tag && (
                <Text size="xs" muted>
                  {'#' + w.tag}
                </Text>
              )}
              {level === 'working' && <Badge tone="success">{t.stage.working}</Badge>}
              <Box grow />
              <Text size="xs" tone="accent" weight="medium">
                {result?.kind === 'opening' ? t.opening : action + ' ↗'}
              </Text>
            </Row>
            {level !== 'working' && (
              <Callout
                tone={tone[level]}
                title={alert ? level + ' ' + t.stage[level] + ' · ' + t.current[level] : t.stage.waiting}
              >
                <Stack gap="xs">
                  <Text weight="medium">{triggerText(t, w, limits)}</Text>
                  {level === 'L1' && (
                    <Text size="xs" muted>
                      {t.next(2 * limits.failures, (2 * limits.idleMs) / 60000)}
                    </Text>
                  )}
                  <Text size="sm">{t.guidance[level]}</Text>
                  {alert && wakeLine && (
                    <Text size="xs" muted>
                      {wakeLine}
                    </Text>
                  )}
                </Stack>
              </Callout>
            )}
          </Box>
        </ListItem>
      </List>
      {result && result.kind !== 'opening' && result.kind !== 'focused' && (
        <Box padding="sm" gap="xs">
          <Text size="xs" tone={result.kind === 'workspace' ? 'neutral' : 'warning'}>
            {t.navigation[result.kind]}
          </Text>
          {result.kind === 'workspace' && <Text size="xs" muted>{'orca_session_id:' + result.chatId}</Text>}
        </Box>
      )}
      {level !== 'working' && (
        <Box gap="xs" padding="sm">
          <Row wrap gap="xs">
            {alert && (
              <Button
                size="xs"
                icon="bell"
                disabled={w.wake?.status.kind === 'pending'}
                onPress={() => ping(w, key)}
              >
                {t.wake[level]}
              </Button>
            )}
            <Button
              size="xs"
              icon="copy"
              variant="outline"
              tooltip={t.copyWorkers}
              onPress={() => copy(target, { kind: 'workers', sessionId: null })}
            >
              {t.workers}
            </Button>
            <Button
              size="xs"
              icon="copy"
              variant="ghost"
              tooltip={t.copyLive}
              onPress={() => copy(target, { kind: 'live', sessionId: null })}
            >
              {t.liveCheck}
            </Button>
          </Row>
          <CopyFeedback target={target} />
        </Box>
      )}
    </Box>
  )
}

async function clearResolved() {
  const before = read(tower)
  try {
    const data = await plugin.request('tower.clearResolved')
    if (read(tower) === before) set(tower, data)
    set(clearError, data.warning === 'storage')
  } catch {
    set(clearError, true)
  }
}

function ResolvedHistory({ items }: { items: Snapshot['resolved'] }) {
  const t = words()
  return (
    <Collapsible title={t.history + ' · ' + items.length} defaultOpen={false}>
      <Stack gap="sm">
        {read(clearError) && <Text tone="warning">{t.clearError}</Text>}
        {!items.length ? (
          <Text muted size="sm">
            {t.noHistory}
          </Text>
        ) : (
          <Button size="xs" variant="ghost" onPress={clearResolved}>
            {t.clear}
          </Button>
        )}
        {items.map((a, index) => (
          <Box key={a.at + '-' + index} gap="xs">
            <Row align="center" justify="between">
              <Badge tone="neutral">{t.resolved + ' · ' + a.level}</Badge>
              <Time at={a.at} />
            </Row>
            <Text muted truncate size="sm">
              {a.name || (a.runtime === 'chat' ? t.chat : a.runtime === 'terminal' ? t.terminal : a.runtime)}
              {a.tag ? ' #' + a.tag : ''}
            </Text>
          </Box>
        ))}
      </Stack>
    </Collapsible>
  )
}

function filterStage(level: Level | null) {
  set(stage, level === read(stage) ? null : level)
  set(shown, 10)
}

async function toggleAlert(key: AlertSetting) {
  const before = read(tower)
  if (!before || read(savingAlert)) return
  set(savingAlert, true)
  set(alertError, null)
  try {
    const value = !before.alertSettings[key]
    const data = await plugin.request('tower.setAlertSetting', { key, value })
    // A newer Settings edit may have already arrived via tower.changed.
    if (read(tower) === before) set(tower, data)
  } catch {
    set(alertError, key)
  } finally {
    set(savingAlert, false)
  }
}

function AlertControls({ alertSettings }: { alertSettings: Snapshot['alertSettings'] }) {
  const t = words()
  const failed = read(alertError)
  return (
    <Stack gap="xs">
      <Row gap="xs" wrap>
        {(['autoWakeCoordinator', 'notifyOwner'] as const).map((key) => (
          <Button
            key={key}
            size="xs"
            variant={alertSettings[key] ? 'solid' : 'outline'}
            tone={alertSettings[key] ? 'accent' : 'neutral'}
            tooltip={key === 'autoWakeCoordinator' ? t.autoWakeHint : t.notifyHint}
            disabled={read(savingAlert)}
            onPress={() => toggleAlert(key)}
          >
            {t[key] + ' · ' + (alertSettings[key] ? t.on : t.off)}
          </Button>
        ))}
      </Row>
      {failed && (
        <Text tone="warning" size="xs">
          {t.alertSaveError(t[failed])}
        </Text>
      )}
    </Stack>
  )
}

function Live({ data }: { data: Snapshot }) {
  const t = words()
  const usage = read(quota)
  const warning = usage?.providers.some((p) => p.windows.some((w) => w.left < 15))
    ? t.quotaLow
    : usage?.state === 'error'
      ? t.quotaError
      : ''
  const nav = read(navigation)
  const filter = read(stage)
  const matches = data.workers.filter((w) => !filter || w.level === filter)
  return (
    <Stack gap="sm">
      {warning && <Callout tone="warning">{warning}</Callout>}
      {data.warning && <Callout tone="warning">{t.warnings[data.warning]}</Callout>}
      <Row align="center" justify="between" wrap>
        <Heading level={2}>{t.total(data.workers.length)}</Heading>
        {filter && (
          <Button size="xs" variant="ghost" icon="close" onPress={() => filterStage(null)}>
            {t.clearFilter}
          </Button>
        )}
      </Row>
      <Text size="xs" muted>
        {t.formula}
      </Text>
      <Box columns={2} gap="xs">
        {stages.map((level) => (
          <Box
            key={level}
            minWidth={0}
            border={filter === level ? tone[level] : true}
            background={filter === level ? tone[level] : 'card'}
            radius="md"
          >
            <List label={t.stage[level]}>
              <ListItem current={filter === level} onPress={() => filterStage(level)}>
                <Box align="center" gap="xs" minWidth={0}>
                  <Text weight="semibold" tone={data.counts[level] ? tone[level] : 'neutral'}>
                    {(isAlert(level) ? level + ':' : '') + data.counts[level]}
                  </Text>
                  <Text size="xs" tone={data.counts[level] ? tone[level] : 'neutral'}>
                    {t.stage[level]}
                  </Text>
                </Box>
              </ListItem>
            </List>
          </Box>
        ))}
      </Box>
      <AlertControls alertSettings={data.alertSettings} />
      <Collapsible title={t.showFlow} defaultOpen={false}>
        <Stack gap="xs">
          <Text size="xs">{t.flow}</Text>
          <Text size="xs">{t.guide(data.limits.failures, data.limits.idleMs / 60000)}</Text>
          <Text muted size="xs">
            {t.waitingGuide}
          </Text>
          <Text muted size="xs">
            {t.circuitBreaker}
          </Text>
        </Stack>
      </Collapsible>
      {nav && nav.result.kind !== 'opening' && !data.workers.some((w) => sameTarget(w, nav.target)) && (
        <Text tone="warning" size="xs">{t.navigation.stale}</Text>
      )}
      {!matches.length && (
        <EmptyState
          icon="terminal"
          title={filter ? t.noMatches : t.empty}
          description={filter ? undefined : t.waiting}
        />
      )}
      {matches.slice(0, read(shown)).map((w) => (
        <WorkerCard key={w.terminalId ?? w.paneKey ?? ''} worker={w} limits={data.limits} />
      ))}
      {matches.length > read(shown) && (
        <Button size="sm" variant="ghost" onPress={() => set(shown, read(shown) + 10)}>
          {t.more}
        </Button>
      )}
      <Separator />
      <ResolvedHistory items={data.resolved} />
    </Stack>
  )
}

function Sessions({ t }: { t: Words }) {
  const data = read(history)
  const filter = read(query).trim().toLowerCase()
  const matches = data?.sessions.filter((s) =>
    [s.title, s.agent, s.branch, s.sessionId].some((field) => field?.toLowerCase().includes(filter))
  )
  return (
    <Stack gap="sm">
      <Row align="center" justify="between">
        <Heading level={2}>{t.past}</Heading>
        <IconButton icon="refresh" label={t.refreshSessions} variant="ghost" onPress={loadSessions} />
      </Row>
      <Text size="xs" muted>
        {t.metadata}
        {data?.truncated ? ' · ' + t.truncated : ''}
      </Text>
      <Input
        label={t.filter}
        labelHidden
        type="search"
        value={read(query)}
        placeholder={t.search}
        onChange={(value) => set(query, value)}
      />
      {read(historyError) ? (
        <Callout tone="warning" title={t.historyError}>
          {t.refresh}
        </Callout>
      ) : !matches ? (
        <Spinner label={t.loadingSessions} />
      ) : matches.length === 0 ? (
        <EmptyState title={filter ? t.noSearch : t.noSessions} icon="search" />
      ) : (
        matches.map((s) => (
          <Box key={s.sessionId} gap="xs" paddingY="sm">
            <Row align="center" justify="between">
              <Badge tone={s.running ? 'success' : 'neutral'}>
                {s.agent}
                {s.running ? ' · ' + t.running : ''}
              </Badge>
              <Time at={s.updatedAt} />
            </Row>
            <Text weight="medium">{s.title || t.untitled}</Text>
            <Text muted truncate size="xs">
              {s.sessionId}
            </Text>
            {s.branch && (
              <Text muted truncate size="xs">
                {s.branch}
              </Text>
            )}
            {validSessionId(s.sessionId) && (
              <Stack gap="xs">
                <Row>
                  <Button
                    size="xs"
                    icon="copy"
                    variant="ghost"
                    tooltip={t.copyAsk}
                    onPress={() =>
                      copy('session:' + s.sessionId, { kind: 'session', sessionId: s.sessionId })
                    }
                  >
                    {t.ask}
                  </Button>
                </Row>
                <CopyFeedback target={'session:' + s.sessionId} />
              </Stack>
            )}
          </Box>
        ))
      )}
    </Stack>
  )
}

export default function Panel() {
  const data = read(tower)
  const t = words()
  return (
    <Stack gap="md">
      <Row align="center" justify="between">
        <Heading>{t.title}</Heading>
        <Button size="xs" variant="ghost" tooltip={t.language} onPress={toggleLanguage}>
          中 / EN
        </Button>
      </Row>
      {read(languageError) && <Callout tone="warning">{t.languageError}</Callout>}
      <Tabs label={t.view} value={read(tab)} onChange={selectTab}>
        <Tab value="live" label={t.live} icon="activity">
          {read(loadError) && (
            <Button icon="refresh" onPress={refresh}>
              {t.retry}
            </Button>
          )}
          {data ? <Live data={data} /> : !read(loadError) && <Spinner label={t.loading} />}
        </Tab>
        <Tab value="sessions" label={t.sessions} icon="book">
          <Sessions t={t} />
        </Tab>
        <Tab value="routing" label={t.routing} icon="branch">
          <QuotaCard t={t} />
          <Routing t={t} />
        </Tab>
      </Tabs>
    </Stack>
  )
}
