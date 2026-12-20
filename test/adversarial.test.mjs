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
    const log = t.mock.method(console, 'info', () => {})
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
    assert.equal(JSON.parse(log.mock.calls[0].arguments[0]).reviewRequired, true)
    assert.equal(run.result, 'No changes')
    assert(failure === 'release' ? run.reservationError : run.reset.status === 'blocked')
  })
}

test('missing screenshots preserve receipts only after terminal state arrives, and recover without losing grades', async (t) => {
  const history = await import('../public/history.js')
  let unavailable = true
  const requested = []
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
    requested.push(url)
    if (unavailable && url.endsWith('-1.png')) throw new DOMException('slow screen', 'TimeoutError')
    return new Response('first', { headers: { 'content-type': 'image/png' } })
  })
  await history.open()
  const run = {
    id: 'partial',
    start: 1,
    frame: 2,
    steps: [
      { type: 'click', at: 2 },
      { type: 'code', at: 3 },
    ],
    result: 'Done',
    reset: { status: 'verified', scope: 'auto', integrity: { status: 'verified' }, journal: [{ status: 'confirmed' }] },
    meter: { usd: 0.12 },
    password: 'private',
  }
  function archive() {
    const state = { runs: [] }
    history.merge(state)
    return state.runs[0]
  }
  await history.capture(run)
  assert.equal(archive().result, undefined)
  assert.equal(archive().reset.status, 'blocked')
  assert.equal(archive().reset.integrity, undefined)
  run.end = 5
  await history.capture(run)
  const archived = archive()
  assert(archived.incompleteFrames)
  assert.equal(archived.frame, 2)
  assert.equal(archived.result, 'Done')
  assert.equal(archived.meter.usd, 0.12)
  assert.equal(archived.reset.integrity.status, 'verified')
  assert.equal(archived.reset.journal[0].status, 'confirmed')
  assert.equal(archived.password, undefined)
  await history.grade(run, { at: 6, verdict: 'pass' })
  unavailable = false
  await history.capture(run)
  assert.equal(archive().incompleteFrames, undefined)
  assert.equal(archive().review.verdict, 'pass')
  assert.deepEqual(requested, [
    '/partial-0.png',
    '/partial-1.png',
    '/partial-2.png',
    '/partial-1.png',
    '/partial-1.png',
  ])
})
