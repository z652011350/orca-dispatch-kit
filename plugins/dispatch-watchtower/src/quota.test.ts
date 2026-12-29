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

test('quota checks prefer the repository, coalesce requests, expire at five minutes and refresh on demand', async () => {
  let now = 100
  let calls = 0
  const probe = quotaProbe(
    async (file, argv, options) => {
      calls++
      assert.equal(file, 'python3')
      assert.deepEqual(argv, [quotaPaths()[0], '--json'])
      assert.equal(options.timeout, 12_000)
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
