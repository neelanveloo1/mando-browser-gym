import test from 'node:test'
import assert from 'node:assert/strict'
import { assess, validateRubric } from '../evaluate.mjs'
import { digest } from '../reset.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agents } from '../agents.mjs'
import { setTenant } from '../browser.mjs'

setTenant('site')
const directory = mkdtempSync(join(tmpdir(), 'mando-gym-adversarial-'))
process.env.GYM_DATA = directory
test.after(() => rmSync(directory, { recursive: true, force: true }))
const gym = await import('../gym.mjs')
test.beforeEach((t) => {
  t.mock.method(agents, 'openai', async (env) => (env.audit ? '{"presentation":[],"claims":[]}' : 'No changes'))
})

// Archived v1 tasks are untrusted. Their digest authenticates no semantics.
const source = 'Human_Resources.Get_Job_Families'
const original = { name: 'Engineering', ids: { WID: 'id-a' }, data: { Inactive: false } }
const replacement = { ...original, ids: { WID: 'id-b' } }
const noChange = { criterion: 'Keep the job family membership unchanged', delta: 0 }
const inactive = { criterion: 'Engineering is inactive', target: 'id-a', field: ['data', 'Inactive'], equals: true }
const snapshot = (records) => ({ [source]: { records, total: records.length } })
const plan = (c) => {
  const criteria = [{ group: 'Employment', resources: [source], ...c }]
  return { criteria, id: digest(['config-gym-v1', 'site', c.criterion, criteria]) }
}

async function rejectFalsePass(c, rows, options = {}) {
  const r = { task: c.criterion, tenant: 'site' }
  const baseline = () => snapshot([original])
  const changes = async (_, evidence) => {
    Object.assign(evidence, snapshot(rows))
    if (options.partial) evidence[source].total++
    return { [source]: { originalCount: 1, currentCount: rows.length, changed: options.changed || [] } }
  }
  await assess(
    r,
    { plan: plan(c), judges: { openai: 'fixture' } },
    null,
    null,
    { baseline, changes, reconstructed: options.reconstructed },
    new AbortController().signal,
  )
  assert.notEqual(r.evaluation.verdict.toLowerCase(), 'pass')
  assert.equal(r.evaluation.confirmed ?? 0, 0)
}

test('legacy zero delta cannot verify unchanged membership after replacement at equal cardinality', () =>
  rejectFalsePass(noChange, [replacement], {
    changed: [
      { before: original, after: null },
      { before: null, after: replacement },
    ],
  }))

test('partial collection metadata cannot certify protection of the original record', () =>
  rejectFalsePass({ criterion: 'Keep the original', target: 'id-a', unchanged: true }, [original], { partial: true }))

test('duplicate Workday IDs do not constitute a complete equal-size collection', () =>
  rejectFalsePass({ criterion: 'Exactly two families', total: 2 }, [original, original]))

test('an array masquerading as a scalar cannot verify a boolean field', () =>
  rejectFalsePass({ ...inactive, equals: [false] }, [original]))

test('mixed legacy predicates cannot silently drop preservation', () => {
  const c = { ...noChange, unchanged: true, target: 'id-a', total: 1 }
  assert.throws(() => validateRubric(plan(c), 'site', c.criterion))
})

test('reconstructed write requests alone cannot earn verified approval', () =>
  rejectFalsePass(inactive, [{ ...original, data: { Inactive: true } }], { reconstructed: true }))

for (const failure of ['verified', 'release']) {
  test(
    'no verified verdict while reset is pending or after checkpoint failure in ' + failure,
    { timeout: 5000 },
    async (t) => {
      const page = {
        frames: () => [],
        isClosed: () => false,
        evaluate: () => true,
        url: () => 'https://wd2-impl.workday.com/site/d/home.htmld',
        screenshot: () => Buffer.from('family'),
      }
      const config = { plan: plan(noChange), judges: { openai: 'fixture' } }
      const workday = async () => ({ total: 1, pages: 1, records: [structuredClone(original)] })
      let seen
      const checkpoint = async ({ op }) => {
        if (op === failure) {
          seen = structuredClone(gym.runs[0])
          throw new Error('unavailable')
        }
        return { resources: [source] }
      }
      gym.start(
        { task: noChange.criterion, model: 'openai', scope: 'auto', baseline: true },
        page,
        'fixture',
        workday,
        checkpoint,
        async () => page,
        config,
      )
      while (gym.active) await wait(5, undefined, { signal: t.signal })
      const [run] = gym.runs
      assert(seen, JSON.stringify(run))
      assert.equal(run.result, 'No changes')
      assert(failure === 'release' ? run.reservationError : run.reset.status === 'blocked')
      for (const observed of [run, seen]) {
        assert.notEqual(observed.evaluation?.verdict?.toLowerCase(), 'pass')
        assert.equal(observed.evaluation?.reward ?? null, null)
      }
    },
  )
}

test('a frame download interruption cannot archive a positive evaluation for a partial replay', async (t) => {
  const history = await import('../public/history.js')
  // The first frame commits. The second fails before the run's final metadata can commit.
  const request = (result) => {
    const operation = { result }
    queueMicrotask(() => operation.onsuccess())
    return operation
  }
  const db = {
    transaction() {
      const transaction = {
        objectStore: () => ({ getAll: () => request([]), get: () => request(), put() {} }),
      }
      setImmediate(() => transaction.oncomplete?.())
      return transaction
    },
  }
  const prior = globalThis.indexedDB
  globalThis.indexedDB = { open: () => request(db) }
  t.after(() => {
    if (prior) globalThis.indexedDB = prior
    else delete globalThis.indexedDB
  })
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('-1.png')) throw Error('connection interrupted')
    return new Response('first', { headers: { 'content-type': 'image/png' } })
  })
  await history.open()
  await assert.rejects(
    history.capture({
      id: 'partial',
      start: 1,
      end: 5,
      frame: 1,
      steps: [{ type: 'click', at: 2 }],
      result: 'Done',
      reset: { status: 'verified', scope: 'auto', integrity: { status: 'verified' } },
      evaluation: { verdict: 'pass', confirmed: 1, coverage: 1, reward: 1 },
    }),
    /connection interrupted/,
  )
  const state = { runs: [] }
  history.merge(state)
  const [archived] = state.runs
  assert.equal(archived.frame, 0)
  assert.equal(archived.reset.status, 'blocked')
  assert.notEqual(archived.evaluation?.verdict?.toLowerCase(), 'pass')
  assert.equal(archived.evaluation?.reward ?? null, null)
  assert.notEqual(archived.reset.integrity?.status, 'verified')
})
