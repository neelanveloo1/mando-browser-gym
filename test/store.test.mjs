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

test('polling retains large API results and replaces the pending action with its verified frame', async (t) => {
  const prior = { action: 'Get_Organizations', output: 'a'.repeat(7000) }
  const click = { action: 'Click OK' }
  const active = { id: 'live', frame: 1, steps: [prior, { ...click, uncertain: true }] }
  const next = { id: 'live', frame: 2, from: 1, steps: [click], end: 10 }
  const replies = [active, next]
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json({ runs: [replies.shift()] }))
  await loadState()
  select(active.id)
  await loadState()
  assert.deepEqual(JSON.parse(fetch.mock.calls[1].arguments[1].body).frames, { live: 1 })
  assert.deepEqual(current().steps, [prior, click])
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

test('the browser can reuse a large evidence packet only if the runner reports its exact digest', async (t) => {
  const packet = { digest: 'abcdef', episode: { before: 'local' } }
  const run = { id: 'research', steps: [{}], frame: 1, end: 2 }
  const replies = [
    { ...run, experiment: { packet } },
    { ...run, experiment: { cached: 'abcdef' } },
    { ...run, experiment: { cached: 'other' } },
  ]
  const request = t.mock.method(globalThis, 'fetch', () => Response.json({ runs: [replies.shift()] }))
  await loadState()
  select(run.id)
  await loadState()
  assert.equal(JSON.parse(request.mock.calls[1].arguments[1].body).packets.research, 'abcdef')
  assert.deepEqual(current().experiment.packet, packet)
  await loadState()
  assert.equal(current().experiment.packet, undefined)
})
