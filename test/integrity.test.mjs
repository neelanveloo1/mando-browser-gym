import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, freezeSpec, hash, replay, goldSpec } from '../research.mjs'
import { assess, validateRubric } from '../evaluate.mjs'
import { digest } from '../reset.mjs'
const source = 'Human_Resources.Get_Job_Families'
const task = 'Activate the family and leave every other field unchanged.'
const tenant = 'test'
const row = (active, side = false) => ({ ids: { WID: 'x' }, data: { active, side } })
const state = (...records) => ({ [source]: { records, total: records.length, complete: true } })
const before = state(row(false))
const after = state(row(true))
const planInput = {
  tenant,
  task,
  criteria: [
    {
      id: 'activation',
      group: 'one',
      objective: 'Activate',
      post: { op: 'changedTo', source, wid: 'x', path: ['active'], value: true },
    },
    {
      id: 'protect',
      group: 'two',
      objective: 'Keep all other fields',
      post: { op: 'only', source, allowed: [{ wid: 'x', paths: [['active']] }] },
    },
  ],
}
const plan = freezeSpec(goldSpec(planInput, task, tenant), before)
test('no points for simply respecting guardrails or violating unflagged permissions', () => {
  for (const end of [before, state(row(true, true))]) {
    const result = evaluate(plan, { before, after: end, integrity: 'verified' })
    assert.equal(result.verdict, 'FAIL')
    assert.equal(result.reward, 0)
  }
})
test('a valid checksum cannot override contradictory integrity metadata', () => {
  const body = {
    plan,
    episode: { before, after, integrity: 'verified' },
    metadata: {
      integrity: 'error',
      restoration: { before: 'a', after: 'b', status: 'quarantined' },
    },
  }
  assert.notEqual(replay({ ...body, digest: hash(body) }).verdict, 'PASS')
  assert.throws(() => replay({ ...body, digest: 'bad checksum' }))
})
test('archived unchanged checks cannot certify a rename from zero delta or drop unknown rules', async () => {
  const criteria = [{ criterion: 'Preserve all data', group: 'all', resources: [source], delta: 0 }]
  const legacy = () => ({ criteria, id: digest(['config-gym-v1', tenant, task, criteria]) })
  const r = { task, tenant }
  const observed = state({ ...row(false), name: 'new' })
  await assess(
    r,
    { plan: legacy(), judges: {} },
    null,
    null,
    {
      baseline: () => before,
      changes: async (_, snapshot) => {
        Object.assign(snapshot, observed)
        return { [source]: { originalCount: 1, currentCount: 1 } }
      },
    },
    new AbortController().signal,
  )
  assert.notEqual(r.evaluation.confirmed, 1)
  criteria[0].forbid = 'other changes'
  assert.throws(() => validateRubric(legacy(), tenant, task))
})
test('contradictory mutation permissions cannot silently proceed', () => {
  const input = structuredClone(planInput)
  input.criteria[1].post.allowed = []
  assert.throws(() => freezeSpec(input, before))
})
test('unbound post-run collections cannot silently contribute to a successful episode', () => {
  const other = { ...after, extra: after[source] }
  assert.notEqual(evaluate(plan, { before, after: other, integrity: 'verified' }).verdict, 'PASS')
})

test('generated criteria bind identities before action and disclose unsupported intent', async () => {
  const { draft } = await import('../evaluate.mjs')
  const resources = [source]
  const goal = {
    criterion: 'Activate family',
    group: 'Activate',
    resources,
    field: ['data', 'active'],
    target: 'x',
    equals: true,
  }
  const plan = { schema: 2, criteria: [goal, { criterion: 'Show the benefit', group: 'Effect', resources: [] }] }
  const generated = draft({ tenant, task }, plan, before)
  assert.equal(generated.criteria[0].post.wid, 'x')
  assert.equal(generated.criteria[1].post.op, 'unknown')
  assert.equal(generated.origin, 'generated')
  assert.equal(evaluate(generated, { before, after, integrity: 'verified' }).reward, null)
  assert.throws(() => draft({ tenant, task }, { ...plan, criteria: [goal, { ...goal, equals: false }] }, before))
})
test('a supplied but incomplete requirement inventory and ungrounded binding are visible', async () => {
  const { reviewSpec } = await import('../research.mjs')
  const raw = structuredClone(planInput)
  raw.requirements = [{ id: 'activate', quote: 'Activate the family' }]
  raw.criteria[0].covers = ['activate']
  const issues = reviewSpec(raw)
  assert(issues.some((x) => x.includes('leave every other field unchanged')))
  assert(issues.some((x) => x.includes('protect')))
})

test('a scope whitelist alone cannot stand in for the requested business outcome', () => {
  assert.throws(() => goldSpec({ ...planInput, criteria: [planInput.criteria[1]] }, task, tenant))
})
test('out-of-scope changes in a baseline source and silent omissions cannot earn a pass', () => {
  const expanded = { ...before, extra: before[source] }
  const bound = freezeSpec(planInput, expanded)
  for (const final of [after, { ...after, extra: after[source] }])
    assert.notEqual(evaluate(bound, { before: expanded, after: final, integrity: 'verified' }).verdict, 'PASS')
})
test('frozen plans are immutable even when shared across caller contexts', () => {
  assert.throws(() => {
    plan.criteria[0].post.value = false
  })
})
test('comparison warns for mismatched or unverified gold runs even without AI checks', async () => {
  const { comparisonWarning } = await import('../public/runs.js')
  const run = (rubric, integrity = 'verified') => ({
    end: 1,
    steps: [{}],
    experiment: { config: { mode: 'gold' }, rubric, integrity },
  })
  assert.match(comparisonWarning([run('a'), run('b')]), /rubric/)
  assert.match(comparisonWarning([run('a'), run('a', 'error')]), /integrity/)
  assert.equal(comparisonWarning([run('a'), run('a')]), '')
})

test('receipt chains tie each edited WID to its own restore and reject missing or reordered snapshots', async () => {
  const { verifiedJournal } = await import('../core/journal.ts')
  const item = { source, operation: 'Put_Job_Family', status: 'verified', target: hash([source, 'x']) }
  const original = hash(before[source].records),
    changed = hash(after[source].records)
  const edit = { ...item, phase: 'forward', before: original, after: changed }
  const undo = { ...item, phase: 'restore', before: changed, after: original }
  const refused = { ...edit, status: 'rejected', after: undefined }
  assert(verifiedJournal(before, before, []))
  assert(verifiedJournal(before, before, [refused]))
  assert(verifiedJournal(before, after, [refused, edit, undo]))
  for (const entries of [
    [],
    [edit],
    [undo, edit],
    [edit, undo, edit, undo],
    [{ ...edit, phase: 'noop' }, undo],
    [{ ...refused, status: 'pending' }],
    [{ ...edit, source: 'unknown' }, undo],
    [{ ...edit, target: 'different' }, undo],
    [edit, { ...undo, target: 'different' }],
    [edit, { ...undo, status: 'rejected' }],
    [
      { ...edit, after: 'third' },
      { ...undo, before: 'third' },
    ],
  ])
    assert.equal(verifiedJournal(before, after, entries), false, JSON.stringify(entries))
  for (const final of [{}, { other: after[source] }, state(), state({ ...row(true), ids: { WID: 'other' } })])
    assert.equal(verifiedJournal(before, final, [edit, undo]), false)
})
