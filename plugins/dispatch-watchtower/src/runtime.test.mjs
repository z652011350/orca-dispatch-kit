import { mock } from 'node:test'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { writeClipboard } from './clipboard.mjs'

test('the closed-panel timer crosses both thresholds and cancels after completion', async () => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  let worker
  try {
    const host = mockHost({
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'statusBar.update': { ok: true }
      }
    })
    worker = await mountWorker(main, { host })
    const status = (state) =>
      worker.emit('agent.status.changed', {
        workspaceId: null,
        paneKey: 'demo',
        state,
        receivedAt: Date.now()
      })
    await status('working')
    mock.timers.tick(300_000)
    assert.equal((await worker.request('tower.snapshot')).counts.L1, 1)
    mock.timers.tick(300_000)
    assert.equal((await worker.request('tower.snapshot')).counts.L2, 1)
    await status('working')
    await status('done')
    const posts = worker.posts.length
    mock.timers.tick(600_000)
    assert.equal((await worker.request('tower.snapshot')).workers.length, 0)
    assert.equal(worker.posts.length, posts)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker?.deactivate()
    mock.timers.reset()
  }
})

test('copy sends plain text only to a fixed writer, falls back on errors', () => {
  const command = 'orca orchestration worker-list --json'
  const writer = (path, argv, options) => {
    assert.equal(path, '/usr/bin/pbcopy')
    assert.deepEqual(argv, [])
    assert.equal(options.shell, false)
    assert.equal(options.input, command)
    return { status: 0 }
  }
  assert.equal(writeClipboard(command, writer, 'darwin'), true)
  assert.equal(
    writeClipboard(command, () => ({ status: 1 }), 'linux'),
    false
  )
  assert.equal(writeClipboard(command, writer, 'unsupported'), false)
})
