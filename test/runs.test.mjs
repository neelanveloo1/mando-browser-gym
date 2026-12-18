import test from 'node:test'
import assert from 'node:assert/strict'
import { apiCalls, workspace, sameTask, needsReview, costsFor, snapshot } from '../public/runs.js'

test('saved replays distinguish local discovery and multiple calls in one script', () => {
  const steps = [0, 2, 0, 4].map((n) => ({ type: 'code', output: JSON.stringify({ calls: Array(n).fill({}) }) }))
  assert.equal(
    steps.map(apiCalls).reduce((a, b) => a + b),
    6,
  )
  assert.equal(apiCalls({ type: 'code', action: 'Query · Locations', output: 'legacy' }), 1)
  assert.equal(apiCalls({ type: 'code', action: 'Failed · JavaScript', output: 'invalid' }), 0)
  assert.equal(apiCalls({ type: 'code', apiCalls: 0 }), 0)
  assert.equal(apiCalls({ type: 'click' }), 0)
})

const attempt = {
  id: 'a',
  task: 'Verify location',
  model: 'openai',
  tenant: 'alpha',
  end: 2,
  steps: [{ type: 'click' }],
  frame: 1,
}

test('show the introduction until verified login, saved history or explicit navigation', () => {
  const guest = { workday: 'Connect', runs: [] }
  for (const workday of ['Connect', 'Opening', 'Sign in'])
    assert.equal(workspace({ ...guest, workday }, false, ''), false)
  assert(workspace({ ...guest, workday: 'Ready' }, false, ''))
  assert(workspace({ ...guest, runs: [attempt] }, false, ''))
  assert(workspace(guest, true, ''))
  for (const hash of ['#runs', '#new']) assert(workspace(guest, false, hash))
})

test('compare matching tasks across models without mixing tenants', () => {
  const other = { ...attempt, model: 'claude' }
  assert(sameTask(attempt, other))
  const gms = { ...attempt, tenant: 'alpha' }
  assert(!sameTask(gms, { ...gms, tenant: 'beta' }))
  assert(!sameTask(gms, { ...gms, task: 'Search' }))
})

test('keep interrupted replays reviewable and exclude pre-action failures', () => {
  const interrupted = { ...attempt, error: 'Stopped' }
  assert(needsReview(attempt))
  assert(needsReview(interrupted))
  assert(!needsReview({ ...interrupted, frame: 0, steps: [] }))
  assert(!needsReview({ ...attempt, end: undefined }))
  assert(!needsReview({ ...attempt, review: { verdict: 'fail' } }))
})

test('split subscription estimates from API usage and skip missing prices', () => {
  const api = { ...attempt, meter: { responses: 2, missing: 1 } }
  const cli = { ...attempt, meter: { ...api.meter, source: 'Codex' } }
  const unknown = { ...attempt, meter: { responses: 1, missing: 1 } }
  const totals = costsFor([api, cli, unknown, attempt])
  assert.deepEqual(totals, { attempts: [api, cli, unknown, attempt], api: [api], codex: [cli] })
})

test('only replay fields survive export and browser storage', () => {
  const clean = { ...attempt, review: { verdict: 'pass' }, meter: { usd: 0.15 } }
  const privateRun = {
    ...clean,
    pending: {},
    password: 'private',
    key: 'private',
    user: 'private',
    steps: [{ type: 'click', raw: 'private' }],
    review: { ...clean.review, token: 'private' },
    meter: { ...clean.meter, key: 'private' },
  }
  assert.deepEqual(snapshot(privateRun), clean)
})
