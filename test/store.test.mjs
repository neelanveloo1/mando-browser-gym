import test from 'node:test'
import assert from 'node:assert/strict'
import { current, running, select, loadState, saveReview } from '../public/store.js'

test('a slow poll cannot replace a newer run or lose the selection', async (t) => {
  const slow = Promise.withResolvers()
  const live = { id: 'one' }
  const latest = [{ ...live, end: 10 }, { id: 'two' }]
  const replies = [Response.json({ runs: [live] }), slow.promise, Response.json({ runs: latest })]
  t.mock.method(globalThis, 'fetch', () => replies.shift())
  await loadState()
  select(live.id)
  assert.equal(current(), running())
  const stale = loadState()
  await loadState()
  slow.resolve(Response.json({ runs: [] }))
  await stale
  assert.deepEqual(current(), latest[0])
  assert.deepEqual(running(), latest[1])
})

test('an expired browser can be refreshed without losing the page or retrying a task', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (path) => {
    requests.push(path)
    return Response.json(requests.length === 1 ? { expired: true, error: 'expired' } : { runs: [] })
  })
  await loadState()
  assert.deepEqual(requests, ['/state', '/state'])
})

test('a grade survives fresh runner state and stays off the network', async (t) => {
  const run = { id: 'graded', model: 'gemini', steps: [{ action: 'click' }], end: 20, frame: 1 }
  t.mock.method(globalThis, 'fetch', async (path) => {
    assert.equal(path, '/state')
    return Response.json({ runs: [run] })
  })
  await loadState()
  select(run.id)
  await saveReview(current(), { verdict: 'fail', wrong: 1, note: 'Wrong record' })
  await loadState()
  assert.equal(current().review.note, 'Wrong record')
  assert.equal(current().review.wrong, 1)
  assert.equal(current().review.verdict, 'fail')
})
