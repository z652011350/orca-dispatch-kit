import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  CodeView,
  EmptyState,
  Heading,
  IconButton,
  Input,
  plugin,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  type PanelContext,
  type Tone
} from 'orca'
import type { Alert, Diagnostic, Inventory, Level, Snapshot } from './protocol'

const tower = atom<Snapshot | null>(null)
const loadError = atom(false)
const tab = atom('section', 'live', { persist: 'plugin' })
const history = atom<Inventory | null>(null)
const historyError = atom(false)
const query = atom('')
const expanded = atom(false)
const feedback = atom<{ key: string; message: string; command?: string } | null>(null)

const tone: Record<Level, Tone> = { working: 'success', L1: 'accent', L2: 'warning', L3: 'danger' }
const guidance = {
  L1: 'Check the first failure or confirm progress.',
  L2: 'Review with a second model family if still stuck.',
  L3: 'Owner review needed. Check the prompt or channel.'
}

async function refresh() {
  set(loadError, false)
  try {
    set(tower, await plugin.request('tower.snapshot'))
  } catch {
    set(loadError, true)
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

function selectTab(value: string) {
  set(tab, value)
  if (value === 'sessions') return loadSessions()
}

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(
    plugin.on('tower.changed', (data) => {
      set(loadError, false)
      set(tower, data)
    })
  )
  void refresh()
  if (read(tab) === 'sessions') void loadSessions()
}

async function copy(key: string, request: Diagnostic) {
  try {
    const { command, copied } = await plugin.request('diagnostic.copy', request)
    set(
      feedback,
      copied ? { key, message: 'Command copied' } : { key, message: 'Select and copy this command', command }
    )
  } catch {
    set(feedback, { key, message: 'Copy unavailable. Try again.' })
  }
}

function FeedItem({ alert, index }: { alert: Alert; index: number }) {
  const key = `${alert.at}-${alert.worker}-${index}`
  const result = read(feedback)
  return (
    <Box gap="xs" padding="sm" border radius="md">
      <Row align="center" justify="between">
        <Badge tone={tone[alert.level]}>{alert.level}</Badge>
        <RelativeTime at={alert.at} format="short" muted />
      </Row>
      <Text truncate weight="medium">
        {alert.worker}
      </Text>
      <Text size="sm">{alert.reason}</Text>
      <Text size="xs" muted>
        {guidance[alert.level]}
      </Text>
      <Row wrap gap="xs">
        <Button
          size="xs"
          icon="copy"
          variant="outline"
          tooltip="Copy active dispatch listing"
          onPress={() => copy(key, { kind: 'workers', sessionId: null })}
        >
          Workers
        </Button>
        <Button
          size="xs"
          icon="copy"
          variant="ghost"
          tooltip="Copy a history query for manual review"
          onPress={() => copy(key, { kind: 'session', sessionId: alert.sessionId })}
        >
          Session query
        </Button>
      </Row>
      {result?.key === key && (
        <Stack gap="xs">
          <Text size="xs" muted>
            {result.message}
          </Text>
          {result.command && <CodeView code={result.command} wrap />}
        </Stack>
      )}
    </Box>
  )
}

function Live({ data }: { data: Snapshot }) {
  const showAll = read(expanded)
  return (
    <Stack gap="md">
      {data.warning && <Callout tone="warning">{data.warning}</Callout>}
      <Heading level={2}>Active workers · {data.workers.length}</Heading>
      {!data.workers.length && (
        <EmptyState
          icon="terminal"
          title="No active terminals"
          description="Waiting for agent activity. Native chat coverage is unverified."
        />
      )}
      {data.workers.length > 0 && (
        <Box maxHeight={300} scroll="y" gap="sm">
          {data.workers.map((w) => (
            <Stack key={w.terminalId ?? w.paneKey ?? ''} gap="xs">
              <Row align="center" gap="sm">
                <Badge tone={tone[w.level]}>{w.level === 'working' ? 'Working' : w.level}</Badge>
                <Text truncate weight="medium">
                  {w.name}
                </Text>
              </Row>
              <Text size="xs" muted>
                {w.outage
                  ? 'Channel issue · '
                  : w.state !== 'working'
                    ? 'Needs a person · '
                    : w.failures
                      ? `${w.failures} failed · `
                      : ''}
                Last activity <RelativeTime at={w.lastActivity} format="short" />
              </Text>
            </Stack>
          ))}
        </Box>
      )}
      <Separator />
      <Heading level={2}>Escalation feed</Heading>
      {data.alerts.length === 0 ? (
        <Text muted size="sm">
          No recent alerts
        </Text>
      ) : (
        <Text muted size="xs">
          Recent alerts may be resolved. Review copied commands before running.
        </Text>
      )}
      {data.alerts.slice(0, showAll ? data.alerts.length : 5).map((alert, index) => (
        <FeedItem key={`${alert.at}-${index}`} alert={alert} index={index} />
      ))}
      {data.alerts.length > 5 && (
        <Button variant="ghost" size="sm" onPress={() => set(expanded, !showAll)}>
          {showAll ? 'Show latest five' : `Show all ${data.alerts.length}`}
        </Button>
      )}
    </Stack>
  )
}

function Sessions() {
  const data = read(history)
  const filter = read(query).trim().toLowerCase()
  const matches = data?.sessions.filter((s) =>
    [s.title, s.agent, s.branch, s.sessionId].some((field) => field?.toLowerCase().includes(filter))
  )
  return (
    <Stack gap="sm">
      <Row align="center" justify="between">
        <Heading level={2}>Past sessions</Heading>
        <IconButton icon="refresh" label="Refresh sessions" variant="ghost" onPress={loadSessions} />
      </Row>
      <Text size="xs" muted>
        Read-only · Local metadata{data?.truncated ? ' · Latest 50 only' : ''}
      </Text>
      <Input
        label="Filter sessions"
        labelHidden
        type="search"
        value={read(query)}
        placeholder="Title, agent, branch or ID"
        onChange={(value) => set(query, value)}
      />
      {read(historyError) ? (
        <Callout tone="warning" title="History unavailable">
          Refresh to try again.
        </Callout>
      ) : !matches ? (
        <Spinner label="Loading sessions" />
      ) : matches.length === 0 ? (
        <EmptyState title={filter ? 'No matching sessions' : 'No local sessions'} icon="search" />
      ) : (
        matches.map((s) => (
          <Box key={s.sessionId} gap="xs" paddingY="sm">
            <Row align="center" justify="between">
              <Badge tone={s.running ? 'success' : 'neutral'}>
                {s.agent}
                {s.running ? ' · live' : ''}
              </Badge>
              <RelativeTime at={s.updatedAt} format="short" muted />
            </Row>
            <Text weight="medium">{s.title || 'Untitled'}</Text>
            <Text muted size="xs">
              {s.sessionId}
            </Text>
            {s.branch && (
              <Text muted truncate size="xs">
                {s.branch}
              </Text>
            )}
          </Box>
        ))
      )}
    </Stack>
  )
}

export default function Panel() {
  const data = read(tower)
  return (
    <Stack gap="md">
      <Heading>Control Tower</Heading>
      {data && (
        <Row gap="xs" wrap>
          <Badge tone="success">Working {data.counts.working}</Badge>
          <Badge tone="accent">L1 {data.counts.L1}</Badge>
          <Badge tone="warning">L2 {data.counts.L2}</Badge>
          <Badge tone="danger">L3 {data.counts.L3}</Badge>
        </Row>
      )}
      <Tabs label="View" value={read(tab)} onChange={selectTab}>
        <Tab value="live" label="Live" icon="activity">
          {read(loadError) && (
            <Button icon="refresh" onPress={refresh}>
              Retry worker
            </Button>
          )}
          {data ? <Live data={data} /> : !read(loadError) && <Spinner label="Loading workers" />}
        </Tab>
        <Tab value="sessions" label="Sessions" icon="book">
          <Sessions />
        </Tab>
      </Tabs>
    </Stack>
  )
}
