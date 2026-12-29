import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import type { Snapshot } from './protocol'

let view: TestPanel | undefined
afterEach(() => view?.unmount())
const empty: Snapshot = {
  workers: [],
  alerts: [],
  counts: { working: 0, L1: 0, L2: 0, L3: 0 },
  warning: ''
}

test('live push, one-click diagnostic requests and manual copy fallback', async () => {
  const host = mockHost({
    requests: {
      'tower.snapshot': empty,
      'diagnostic.copy': ({ kind }) => ({ copied: kind === 'workers', command: 'read-only diagnostic' })
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ label: 'No active terminals' }))
  const now = Date.now()
  await view.post('tower.changed', {
    workers: [
      {
        name: 'Build',
        terminalId: 'term',
        paneKey: 'pane',
        sessionId: 'past',
        workspaceId: null,
        workspaceListId: null,
        state: 'working',
        level: 'L1',
        failures: 2,
        stateStartedAt: now,
        lastActivity: now,
        outage: false
      }
    ],
    counts: { ...empty.counts, L1: 1 },
    warning: '',
    alerts: [{ level: 'L1', at: now, worker: 'term', sessionId: 'past', reason: 'Two failures' }]
  })
  assert.ok(view.find({ text: 'Build' }))
  assert.ok(view.find({ text: 'Two failures' }))
  await view.press({ text: 'Workers' })
  assert.ok(view.find({ text: 'Command copied' }))
  await view.press({ text: 'Session query' })
  assert.equal(view.find({ type: 'CodeView' })?.props.code, 'read-only diagnostic')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('sessions tab loads on demand and filters by title, agent, branch or ID', async () => {
  const host = mockHost({
    requests: {
      'tower.snapshot': empty,
      'sessions.list': {
        truncated: false,
        sessions: [
          {
            sessionId: 'past-a',
            title: 'Review plan',
            agent: 'codex',
            branch: 'main',
            updatedAt: 1,
            running: false
          },
          {
            sessionId: 'past-b',
            title: '验证验收条件',
            agent: 'pi',
            branch: null,
            updatedAt: 2,
            running: true
          }
        ]
      }
    }
  })
  view = await mount(panel, { host })
  assert.equal(host.callsOf('plugin.request').length, 1)
  await view.select({ label: 'View' }, 'sessions')
  assert.ok(view.find({ text: 'Review plan' }))
  for (const filter of ['验收', 'PI', 'past-b']) {
    await view.type({ label: 'Filter sessions' }, filter, { replace: true })
    assert.ok(view.find({ text: '验证验收条件' }))
    assert.equal(view.find({ text: 'Review plan' }), null)
  }
  await view.type({ label: 'Filter sessions' }, 'main', { replace: true })
  assert.ok(view.find({ text: 'Review plan' }))
  await view.type({ label: 'Filter sessions' }, 'unknown', { replace: true })
  assert.ok(view.find({ label: 'No matching sessions' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('unavailable session history leaves monitoring accessible', async () => {
  view = await mount(panel, {
    host: mockHost({
      requests: {
        'tower.snapshot': empty,
        'sessions.list': () => {
          throw hostError('unavailable')
        }
      }
    })
  })
  await view.select({ label: 'View' }, 'sessions')
  assert.ok(view.find({ type: 'Callout' }))
  await view.select({ label: 'View' }, 'live')
  assert.ok(view.find({ text: 'No recent alerts' }))
  assert.deepEqual(view.errors, [])
})
