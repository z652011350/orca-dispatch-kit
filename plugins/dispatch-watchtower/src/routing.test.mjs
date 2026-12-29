import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { piModels } from './pi-models'
import { defaultRouting, validRouting } from './routing-schema'
import { routingSummary, messages } from './i18n'
import * as main from './worker'

function isolated(testBody) {
  return async () => {
    const home = mkdtempSync(join(tmpdir(), 'tower-'))
    const config = join(home, 'local', 'routing.json')
    const original = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      ORCA_ROUTING_CONFIG: process.env.ORCA_ROUTING_CONFIG
    }
    Object.assign(process.env, { HOME: home, USERPROFILE: home, ORCA_ROUTING_CONFIG: config })
    let worker
    try {
      const host = mockHost({
        results: {
          'workspace.list': { workspaces: [], truncated: false },
          'statusBar.update': { ok: true }
        }
      })
      worker = await mountWorker(main, { host })
      await testBody({ worker, host, home, config })
      assert.deepEqual(worker.refusals, [])
      assert.deepEqual(worker.logs, [])
    } finally {
      await worker?.deactivate()
      for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      rmSync(home, { recursive: true, force: true })
    }
  }
}

test('Pi discovery projects direct IDs only, ignores nested lookalikes and fails closed', () => {
  const project = (text) => piModels(new TextEncoder().encode(text))
  const nested = { models: [{ id: 'discard' }] }
  assert.deepEqual(
    project(
      JSON.stringify({
        providers: {
          demo: { other: nested, models: [{ id: 'a' }, { id: 'a' }, { id: 'group/b' }, { id: 123 }, nested] },
          bad: { models: [{ id: 'not an id' }] },
          'invalid provider': nested
        },
        ignored: { providers: { other: nested } }
      })
    ),
    ['demo/a', 'demo/group/b']
  )
  assert.deepEqual(project('{"providers":{"demo":{"models":[{"id":"ok"}]}}'), [])
  assert.deepEqual(project('{}'), [])
})

test(
  'routing uses missing defaults, detects Pi IDs, saves atomically, mirrors and resets',
  isolated(async ({ worker, host, home, config }) => {
    const catalog = join(home, '.pi', 'agent', 'models.json')
    mkdirSync(dirname(catalog), { recursive: true })
    writeFileSync(
      catalog,
      JSON.stringify({
        providers: {
          demo: {
            ignored: 'discard',
            models: [{ id: 'model', other: 'discard' }, { id: 'unused' }]
          }
        }
      })
    )
    const initial = await worker.request('watchtower.getRouting')
    assert.equal(initial.saved, false)
    assert.equal(initial.path, config)
    assert.equal(existsSync(config), false)
    assert.deepEqual(initial.config, defaultRouting())
    assert.deepEqual(initial.models, ['demo/model', 'demo/unused'])
    assert.ok(!JSON.stringify(initial).includes('discard'))
    const next = defaultRouting()
    next.slots.S2.primary = { agent: 'pi', model: 'demo/model', effort: 'max' }
    next.slots.S2.notes = 'local note'
    next.slots.S5.enabled = false
    const saved = await worker.request('watchtower.saveRouting', { config: next, previous: initial.config })
    assert.equal(saved.mirrored, true)
    assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), next)
    assert.deepEqual(readdirSync(dirname(config)), ['routing.json'])
    if (process.platform !== 'win32') assert.equal(statSync(config).mode & 0o777, 0o600)
    assert.equal(host.data().storage['routing.summary'][1].primary, 'pi')
    assert.ok(!/demo\/|local note|discard/.test(JSON.stringify([host.data().storage, worker.posts])))
    assert.deepEqual((await worker.request('watchtower.getRouting')).config, next)
    const summary = routingSummary(messages['zh-CN'], next)
    assert.match(summary, /重型工程.*首选 pi · demo\/model · 最高/)
    assert.ok(!summary.includes('local note'))
    assert.deepEqual((await worker.request('watchtower.resetRouting')).config, defaultRouting())
    assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), defaultRouting())
  })
)

test(
  'invalid saves and broken manual files do not replace any user data',
  isolated(async ({ worker, config }) => {
    const valid = defaultRouting()
    const invalid = [
      { ...valid, extra: true },
      { ...valid, version: 0 },
      { ...valid, slots: {} },
      ...[
        { tiers: ['T0', 'T0'] },
        { tiers: [] },
        { enabled: 'yes' },
        { notes: 'a'.repeat(501) },
        { primary: { ...valid.slots.S1.primary, model: 'bad model' } },
        { fallback: { ...valid.slots.S1.fallback, agent: 'unknown' } },
        { primary: { ...valid.slots.S1.primary, effort: 'unknown' } }
      ].map((patch) => ({ ...valid, slots: { ...valid.slots, S1: { ...valid.slots.S1, ...patch } } }))
    ]
    for (const input of invalid) {
      assert.equal(validRouting(input), false)
      await assert.rejects(worker.request('watchtower.saveRouting', { config: input, previous: valid }))
    }
    assert.equal(existsSync(config), false)
    mkdirSync(dirname(config), { recursive: true })
    writeFileSync(config, '{invalid')
    assert.equal((await worker.request('watchtower.getRouting')).config, null)
    assert.equal(readFileSync(config, 'utf8'), '{invalid')
    writeFileSync(config, JSON.stringify(valid))
    assert.deepEqual((await worker.request('watchtower.getRouting')).config, valid)
  })
)

test(
  'unsaved drafts cannot silently overwrite a newer manual edit',
  isolated(async ({ worker, config }) => {
    const { config: previous } = await worker.request('watchtower.getRouting')
    const manual = defaultRouting()
    manual.slots.S1.notes = 'changed'
    mkdirSync(dirname(config), { recursive: true })
    writeFileSync(config, JSON.stringify(manual))
    await assert.rejects(worker.request('watchtower.saveRouting', { previous, config: defaultRouting() }))
    assert.deepEqual((await worker.request('watchtower.getRouting')).config, manual)
  })
)

// The skill can be installed independently. When both are present, exercise
// its public CLI against the same temporary file used by the real worker.
const helper = fileURLToPath(
  new URL('../../../skills/orca-model-routing/scripts/get_routing.py', import.meta.url)
)
if (existsSync(helper)) {
  test(
    'standalone Python routing matches the default template and reads worker edits',
    isolated(async ({ worker }) => {
      const query = (...args) =>
        JSON.parse(execFileSync('python3', [helper, '--json', ...args], { encoding: 'utf8' }))
      const previous = (await worker.request('watchtower.getRouting')).config
      assert.deepEqual(query(), previous)
      const config = defaultRouting()
      config.slots.S2.notes = '跨语言测试'
      config.slots.S2.primary.model = 'model-b'
      config.slots.S2.enabled = false
      await worker.request('watchtower.saveRouting', { config, previous })
      assert.deepEqual(query('--slot', 'S2'), config.slots.S2)
      assert.deepEqual(query(), config)
    })
  )
}
