import test from 'node:test'
import assert from 'node:assert/strict'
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
  t.mock.method(agents, 'openai', async () => 'No changes')
})

const source = 'Human_Resources.Get_Job_Families'
const original = { name: 'Engineering', ids: { WID: 'id-a' }, data: { Inactive: false } }
for (const failure of ['verified', 'release']) {
  test('completion waits for checkpoint and reports failure in ' + failure, { timeout: 5000 }, async (t) => {
    const page = {
      frames: () => [],
      isClosed: () => false,
      evaluate: () => true,
      url: () => 'https://wd2-impl.workday.com/site/d/home.htmld',
      screenshot: () => Buffer.from('family'),
    }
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
      { task: 'Keep record membership unchanged', model: 'openai', scope: 'auto', baseline: true },
      page,
      'fixture',
      workday,
      checkpoint,
      async () => page,
    )
    while (gym.active) await wait(5, undefined, { signal: t.signal })
    const [run] = gym.runs
    assert(seen, JSON.stringify(run))
    assert.equal(seen.end, undefined)
    assert.equal(run.result, 'No changes')
    assert(failure === 'release' ? run.reservationError : run.reset.status === 'blocked')
  })
}

test('a frame download interruption cannot archive a final result for a partial replay', async (t) => {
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
    }),
    /connection interrupted/,
  )
  const state = { runs: [] }
  history.merge(state)
  const [archived] = state.runs
  assert.equal(archived.result, undefined)
  assert.equal(archived.frame, 0)
  assert.equal(archived.reset.status, 'blocked')
  assert.notEqual(archived.reset.integrity?.status, 'verified')
})
