import { assert, test } from 'orca/testing'
import { quotaPaths } from './local-process.mjs'
import { parseQuota, quotaProbe } from './quota'

const report = JSON.stringify({
  checkedAt: '2026-01-01T00:00:00Z',
  channels: [
    { agent: 'codex', ok: true, windows: [{ name: 'week', leftPercent: 15, low: true }] },
    { agent: 'antigravity', ok: true, windows: [{ name: 'Gemini Models · Five Hour', leftPercent: 80 }] },
    { agent: 'pi (discard)', ok: true, localModelsTotal: 5, ignored: 'discard' }
  ]
})

test('quota reads the checked time and only window metadata, excluding aliases and raw errors', () => {
  const data = parseQuota(report, 0)
  assert.equal(data.checkedAt, Date.parse('2026-01-01T00:00:00Z'))
  assert.equal(data.state, 'ok')
  assert.deepEqual(data.providers, [
    { name: 'Codex', ok: true, windows: [{ group: '', span: 'week', left: 15 }] },
    { name: 'Antigravity', ok: true, windows: [{ group: 'Gemini', span: '5h', left: 80 }] },
    { name: 'Pi', ok: true, windows: [] }
  ])
  const partial = parseQuota(
    JSON.stringify({
      channels: [
        { agent: 'codex', ok: true, windows: [{ name: '/discard', leftPercent: 14.9 }] },
        { agent: 'pi (discard)', ok: false, error: 'discard' }
      ]
    }),
    12
  )
  assert.equal(partial.state, 'error')
  assert.equal(partial.providers[0].windows[0].left, 14.9)
  assert.ok(!JSON.stringify(partial).includes('discard'))
})

test('empty quota windows fail for Codex and Antigravity but not for local Pi readiness', () => {
  for (const agent of ['codex', 'antigravity', 'pi']) {
    const data = parseQuota(JSON.stringify({ channels: [{ agent, ok: true, windows: [] }] }), 0)
    assert.equal(data.state, agent === 'pi' ? 'ok' : 'error')
    assert.equal(data.providers[0].ok, agent === 'pi')
  }
})

test('quota checks prefer the repository, coalesce requests, expire at five minutes and refresh on demand', async () => {
  let now = 100
  let calls = 0
  const probe = quotaProbe(
    async (file, argv, options) => {
      calls++
      assert.equal(file, 'python3')
      assert.deepEqual(argv, [quotaPaths()[0], '--json'])
      assert.equal(options.timeout, 30_000)
      assert.equal(options.shell, false)
      assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 1024 * 1024)
      return report
    },
    () => true,
    () => now
  )
  const both = await Promise.all([probe(), probe()])
  assert.equal(both[0].state, 'ok')
  assert.equal(calls, 1)
  now += 299_999
  await probe()
  assert.equal(calls, 1)
  now++
  await probe()
  await probe(true)
  assert.equal(calls, 3)
})

test('quota errors expire after 30 seconds and a recovered probe keeps the five-minute TTL', async () => {
  let now = 0
  let calls = 0
  const probe = quotaProbe(
    async () => {
      if (++calls === 1) throw new Error('timeout')
      return report
    },
    () => true,
    () => now
  )
  assert.equal((await probe()).state, 'error')
  now = 29_999
  assert.equal((await probe()).state, 'error')
  assert.equal(calls, 1)
  now++
  assert.equal((await probe()).state, 'ok')
  now += 299_999
  await probe()
  assert.equal(calls, 2)
})

test('a missing quota helper stays cached for five minutes', async () => {
  let now = 0
  let installed = false
  const probe = quotaProbe(
    async () => report,
    () => installed,
    () => now
  )
  assert.equal((await probe()).state, 'unavailable')
  installed = true
  now = 299_999
  assert.equal((await probe()).state, 'unavailable')
  now++
  assert.equal((await probe()).state, 'ok')
})

test('missing, fallback, bad JSON, timeout and invalid percentages degrade safely', async () => {
  const missing = quotaProbe(
    async () => report,
    () => false
  )
  assert.deepEqual((await missing()).state, 'unavailable')
  const fallback = quotaProbe(
    async (_, args) => {
      assert.equal(args[0], quotaPaths()[1])
      return report
    },
    (path) => path === quotaPaths()[1]
  )
  assert.equal((await fallback()).state, 'ok')
  for (const output of [null, 'invalid', '{}', report.replace('"leftPercent":15', '"leftPercent":999')]) {
    const probe = quotaProbe(
      async () => {
        if (output === null) throw new Error('discard')
        return output
      },
      () => true
    )
    const data = await probe()
    assert.equal(data.state, 'error')
    assert.ok(!JSON.stringify(data).includes('discard'))
  }
})
