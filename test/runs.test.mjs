import test from 'node:test'
import { compare } from '../evidence/compare.mjs'
import assert from 'node:assert/strict'
import {
  apiTotals,
  traceStats,
  coverage,
  timing,
  workspace,
  sameTask,
  needsReview,
  costsFor,
  snapshot,
  archivedReset,
} from '../public/runs.js'

test('legacy restore actions never masquerade as a verified readback', () => {
  const steps = [
    { type: 'code' },
    { type: 'reset', action: 'Reset · Submitted Put_Work_Schedule_Calendar_Group · Example' },
  ]
  const older = archivedReset({ steps })
  assert.equal(older.status, 'recorded')
  assert.equal(older.taskSteps, 1)
  assert.equal(older.scope, 'legacy')
  assert.equal(archivedReset({ steps: [] }), undefined)
  assert.equal(archivedReset({ steps, reset: { status: 'verified' } }).status, 'verified')
})

test('saved replays distinguish local discovery and multiple calls in one script', () => {
  const steps = [0, 2, 0, 4].map((n) => ({ type: 'code', output: JSON.stringify({ calls: Array(n).fill({}) }) }))
  assert.deepEqual(apiTotals(steps), { calls: 6, writes: 0, confirmed: 0, rejected: 0, unverified: 0 })
  assert.deepEqual(
    apiTotals([
      { type: 'code', action: 'Query · Locations', output: 'legacy' },
      { type: 'code', action: 'Failed · JavaScript', output: 'invalid' },
      { type: 'code', apiCalls: 0 },
      { type: 'click' },
    ]),
    { calls: 1, writes: 0, confirmed: 0, rejected: 0, unverified: 0 },
  )
})

test('archived scripts recover write counts from receipts even when an older tab saved only apiCalls', () => {
  const script = {
    type: 'code',
    apiCalls: 3,
    output: JSON.stringify({ calls: [{ kind: 'write' }, { kind: 'read' }, { kind: 'write' }] }),
  }
  assert.deepEqual(apiTotals([script]), { calls: 3, writes: 2, confirmed: 0, rejected: 0, unverified: 2 })
  assert.deepEqual(apiTotals(snapshot({ steps: [{ ...script, apiWrites: 2 }] }).steps), {
    calls: 3,
    writes: 2,
    confirmed: 0,
    rejected: 0,
    unverified: 2,
  })
})

test('compare the same prompt with changing record coverage, write outcomes and human waits', () => {
  const a = { task: 'A', tenant: 'b', reset: { scope: 'auto', resources: ['x'], fingerprint: '1' } }
  const b = { ...a, reset: { ...a.reset, resources: ['x', 'y'], fingerprint: '2' } }
  assert(sameTask(a, b))
  const blocked = { ...a, end: 1, error: 'Provider rejected key', steps: [] }
  assert.match(coverage([blocked, b]), /stopped run/)
  assert.match(coverage([a, b]), /Tracked records differ/)
  b.reset.resources = ['x']
  assert.match(coverage([a, b]), /Starting records differ/)
  const calls = ['confirmed', 'rejected', 'rejected', 'unverified'].map((status) => ({ kind: 'write', status }))
  assert.deepEqual(apiTotals([{ type: 'code', output: JSON.stringify({ calls }) }]), {
    calls: 4,
    writes: 4,
    confirmed: 1,
    rejected: 2,
    unverified: 1,
  })
  const r = { steps: [], start: 10, agentStart: 20, setupWait: 2, agentWait: 7, agentEnd: 50, end: 80, waitMs: 12 }
  assert.deepEqual(timing(snapshot(r)), { setup: 8, agent: 23, wait: 12, cleanup: 27 })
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

test('separate subscriptions and settlements while tracking unpriced tasks and checks', () => {
  const api = { ...attempt, meter: { responses: 2, missing: 1 } }
  const cli = { ...attempt, meter: { ...api.meter, source: 'Codex' } }
  const unknown = { ...attempt, meter: { responses: 1, missing: 1 } }
  api.evaluation = unknown
  api.regrade = { model: 'openai', meter: { responses: 1, missing: 0, usd: 0.07 } }
  const totals = costsFor([api, cli, unknown, attempt], (r) => r === attempt)
  assert.deepEqual(totals, { api: [api, unknown], checks: [unknown, api.regrade], codex: [cli] })
  const earlier = { model: 'openai', meter: { responses: 1, missing: 0, usd: 0.02 } }
  api.regrade.previous = [earlier]
  assert.deepEqual(costsFor([api]).checks, [unknown, earlier, api.regrade])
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

test('trace metrics isolate actor actions from passive frames, skipped inputs and cleanup', () => {
  const steps = [
    { type: 'click', approved: true },
    { type: 'observe' },
    { type: 'code', apiCalls: 2, apiWrites: 1, confirmed: 1 },
    { type: 'blocked' },
    { type: 'code', apiCalls: 1 },
    { type: 'keypress' },
    { type: 'click' },
  ]
  const trace = snapshot({ steps, reset: { taskSteps: 6 }, approvals: [{ decision: 'approved' }] })
  assert.equal(trace.steps[0].approved, true)
  assert.deepEqual(trace.approvals, [{ decision: 'approved' }])
  assert.deepEqual(traceStats(trace), {
    calls: 3,
    reads: 2,
    writes: 1,
    confirmed: 1,
    rejected: 0,
    unverified: 0,
    browserActions: 2,
    scripts: 2,
    switches: 2,
    timingMs: undefined,
  })
})

test('comparison warnings follow run conditions regardless of task, model or tool choice', () => {
  const fingerprint = '0'.repeat(64)
  const run = {
    approvals: [],
    task: 'New task',
    tenant: 'test',
    model: 'claude',
    steps: [],
    instructions: 'shared',
    runnerSHA256: 'a'.repeat(64),
    oauth: false,
    end: 1,
    reset: {
      scope: 'auto',
      preflight: [],
      resources: ['data'],
      fingerprint,
      status: 'verified',
      integrity: { scope: 'tracked', status: 'verified', before: fingerprint, after: fingerprint },
    },
  }
  const other = snapshot({ ...run, model: 'gemini', steps: [{ type: 'click' }] })
  assert.equal(coverage([run, other]), '')
  const files = [run, other].map((r, i) => ({ ...r, format: 'config-gym/1', id: 'run' + i, version: r.model }))
  assert.equal(compare(run.runnerSHA256, files), '')
  const broken = structuredClone(files)
  broken[0].reset.integrity.after = 'f'.repeat(64)
  assert.throws(() => compare(run.runnerSHA256, broken), /inconsistent/)
  assert.match(compare(run.runnerSHA256, [files[0], { ...files[1], error: 'failure' }]), /stopped/)
  assert.throws(() => compare('b'.repeat(64), files), /runner build/)
  assert.throws(
    () => compare(run.runnerSHA256, [files[0], { ...files[1], runnerSHA256: undefined, oauth: undefined }]),
    /Missing or different runner build/,
  )
  assert.throws(() => compare(run.runnerSHA256, [files[0], files[0]]), /Duplicate/)
  assert.throws(() => compare(run.runnerSHA256, [files[0], { ...files[1], task: 'other' }]), /Task/)
  for (const [change, pattern] of [
    [{ runnerSHA256: 'b'.repeat(64) }, /runner builds/],
    [{ runnerSHA256: undefined }, /missing runner/],
    [{ instructions: 'different' }, /instructions/],
    [{ oauth: true }, /REST/],
    [{ approvals: [{ phase: 'setup' }] }, /approvals/],
    [{ reset: { ...run.reset, preflight: ['data'] } }, /before the agents/],
    [{ reset: { ...run.reset, status: 'blocked' } }, /Verify the reset/],
  ])
    assert.match(coverage([run, { ...other, ...change }]), pattern)
  assert.match(coverage([{}, {}]), /build unknown/)
})
