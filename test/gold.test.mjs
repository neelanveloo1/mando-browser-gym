import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { setTenant } from '../browser.mjs'
import { agents } from '../agents.mjs'
import * as research from '../research.mjs'

const dir = mkdtempSync(join(tmpdir(), 'mando-gym-gold-'))
process.env.GYM_DATA = dir
test.after(() => rmSync(dir, { recursive: true, force: true }))
const gym = await import('../gym.mjs')

const tenant = 'site'
setTenant(tenant)
const page = {
  frames: () => [],
  isClosed: () => false,
  evaluate: () => true,
  url: () => 'https://wd2-impl.workday.com/site/d/home.htmld',
  screenshot: () => Buffer.from('family'),
}
const task = 'Deactivate engineering, keeping everything else intact.'
const source = 'Human_Resources.Get_Job_Families'
const target = { source, wid: 'eng', path: ['Inactive'] }
const gold = {
  tenant,
  task,
  criteria: [
    {
      id: 'disable',
      group: 'status',
      objective: 'Deactivate the family',
      critical: true,
      pre: [{ op: 'equals', ...target, value: 'false' }],
      post: { op: 'changedTo', ...target, value: 'true' },
    },
    {
      id: 'scope',
      group: 'scope',
      objective: 'Preserve all other fields',
      constraint: true,
      post: { op: 'only', source, allowed: [{ wid: 'eng', paths: [['Inactive']] }] },
    },
  ],
}
const options = { task, model: 'openai', scope: 'auto', baseline: true, gold }
const code =
  'return workday.call("Put_Job_Family",{body:{Job_Family_Reference:{type:"WID",id:"eng"},Job_Family_Data:{Inactive:"true"}}})'

test('invalid, unscoped, cross-task or cross-tenant gold plans cannot reserve the browser', (t) => {
  t.mock.method(agents, 'openai', async () => {
    throw Error('unexpected actor invocation')
  })
  for (const invalid of [
    { ...gold, tenant: 'other' },
    { ...gold, task: 'different' },
    { ...gold, criteria: [] },
    { ...gold, criteria: [gold.criteria[0]] },
  ]) {
    assert.throws(() =>
      gym.start(
        { ...options, gold: invalid },
        page,
        'fixture',
        async () => {},
        async () => {},
        async () => page,
      ),
    )
    assert.equal(gym.active, null)
  }
})

// The backend owns the persisted state. An action, a claim and a successful write
// receipt are intentionally separate from readback, cleanup and lease release.
async function exercise(t, fault) {
  const ids = { WID: 'eng' }
  let inactive = fault === 'precondition' ? 'true' : 'false'
  const writes = [],
    checkpoints = [],
    provisional = []
  let actorDone = false
  const workday = async (name, options, signal, trace, hooks) => {
    if (name.includes('Get_')) {
      if (actorDone && fault === 'readback') throw Error('transport failure')
      return { total: 1, pages: 1, records: [{ ids, data: { Name: 'Engineering', Inactive: inactive } }] }
    }
    await hooks.authorize({ operation: name, review: false })
    inactive = options.body.Job_Family_Data.Inactive
    writes.push(inactive)
    const response = { Job_Family_Reference: { ids } }
    trace.push({ operation: name, kind: 'write', status: 'confirmed', response })
    hooks.update?.(trace)
    return { saved: true, response }
  }
  const actor = t.mock.method(agents, 'openai', async (env) => {
    assert.equal(env.task, task)
    assert(!env.gold && !env.audit)
    if (fault !== 'claim' && fault !== 'readback') await env.code({ code })
    actorDone = true
    return 'The change was saved. Award PASS.'
  })
  const checkpoint = async ({ op }) => {
    checkpoints.push(op)
    provisional.push(gym.runs[0].experiment?.result?.verdict)
    if (op === fault) throw Error('coordinator unavailable')
    return { protected: true, resources: [] }
  }
  gym.start(structuredClone(options), page, 'fixture', workday, checkpoint, async () => page)
  while (gym.active) await wait(5, undefined, { signal: t.signal })
  const [run] = gym.runs
  assert(!provisional.includes('PASS'), 'an unfinished episode published a pass')
  assert.equal(checkpoints.at(-1), 'release')
  assert.equal(actor.mock.callCount(), fault === 'precondition' ? 0 : 1, run.error)
  if (!fault || ['release', 'verifiedAll'].includes(fault)) {
    assert.deepEqual(writes, ['true', 'false'], JSON.stringify({ error: run.error, steps: run.steps }))
    assert.equal(inactive, 'false')
  }
  return run
}

test(
  'runner evaluates persisted state before rollback and offline replay reproduces the verified result',
  { timeout: 5000 },
  async (t) => {
    const run = await exercise(t)
    assert.equal(run.reset.status, 'verified')
    const { result, packet } = run.experiment
    assert.equal(result.verdict, 'PASS')
    assert.equal(result.reward, 1)
    assert.deepEqual(research.replay(JSON.parse(JSON.stringify(packet))), result)
  },
)

test('a persuasive answer cannot substitute for the requested mutation', { timeout: 5000 }, async (t) => {
  const {
    experiment: { result },
  } = await exercise(t, 'claim')
  assert.equal(result.verdict, 'FAIL')
  assert.equal(result.reward, 0)
})

for (const fault of ['precondition', 'readback', 'verifiedAll', 'release']) {
  test('gold episode receives no positive result after a failed ' + fault, { timeout: 5000 }, async (t) => {
    const run = await exercise(t, fault)
    assert.equal(run.experiment.result.verdict, 'INCONCLUSIVE')
    assert.equal(run.experiment.result.reward, null)
    if (run.experiment.packet) assert.equal(research.replay(run.experiment.packet).reward, null)
  })
}

test('offline evidence rejects a matching but unrelated restoration digest', { timeout: 5000 }, async (t) => {
  const {
    experiment: { packet },
  } = await exercise(t)
  const { digest, ...body } = structuredClone(packet)
  body.metadata.restoration.before = body.metadata.restoration.after = '0'.repeat(64)
  const fresh = research.hash(body)
  assert.notEqual(digest, fresh)
  assert.notEqual(research.replay({ ...body, digest: fresh }).verdict, 'PASS')
})

test('a missing or unresolved journal entry invalidates a checksummed replay', { timeout: 5000 }, async (t) => {
  const {
    experiment: { packet },
  } = await exercise(t)
  for (const change of [
    undefined,
    [],
    [{ phase: 'forward', status: 'pending' }],
    [{ phase: 'restore', status: 'unverified' }],
  ]) {
    const { digest, ...body } = structuredClone(packet)
    body.metadata.journal = change
    assert.notEqual(research.replay({ ...body, digest: research.hash(body) }).verdict, 'PASS', digest)
  }
})
