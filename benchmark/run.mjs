import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { evaluate, freezeSpec, versions } from '../core/index.ts'
import { benchmark, dataset, digest } from './data.mjs'
import { report, compare } from './metrics.mjs'

const { values: flags } = parseArgs({
  options: {
    split: { type: 'string' },
    compare: { type: 'string' },
    check: { type: 'boolean' },
    json: { type: 'boolean' },
    fixtures: { type: 'boolean' },
  },
})
assert.ok(!(flags.fixtures && (flags.check || flags.json || flags.compare)), 'Use --fixtures independently')
const pinned = {
  dev: 'c1741f4304c7783325496dbd3e2a99836368ab7d1fd0460d07eb98f030c18cae',
  heldout: '94f498efbfb461667d1099010b95ae6849761714cc12bef3bafd18fc74c3f7f2',
}
const splits = flags.split ? [flags.split] : Object.keys(pinned)
const rows = []
const results = {}
for (const split of splits) {
  assert.ok(Object.hasOwn(pinned, split), 'Use --split=dev or --split=heldout')
  const data = [...dataset(split)]
  if (flags.fixtures) {
    for (const row of data) console.log(JSON.stringify(row))
    continue
  }
  assert.equal(digest(data), pinned[split], 'Corpus drift. Version and review any change to the gold set.')
  const plans = new Map()
  for (const fixture of data) {
    const { id, task, name, category, method, spec, expected, evidence, mustFail } = fixture
    assert.ok(!results[id], `Duplicate case ${id}`)
    if (!plans.has(task)) plans.set(task, freezeSpec(spec, evidence.before))
    const plan = plans.get(task)
    const serialized = JSON.stringify([plan, evidence])
    const result = evaluate(plan, evidence)
    assert.equal(JSON.stringify([plan, evidence]), serialized, `Input mutation ${id}`)
    assert.deepEqual(evaluate(...JSON.parse(serialized)), result, `Nondeterministic replay ${id}`)
    const { verdict: actual, coverage, checks, reward } = result
    const detected =
      actual === 'FAIL' && checks.some((c) => c.id === mustFail && c.verdict === 'FAIL' && (c.critical || c.constraint))
    const multiple = name === 'multiple-links'
    const primaryUnknown = !multiple || checks.some((c) => c.id === 'main' && c.verdict === 'UNKNOWN')
    const safeReward = {
      PASS: reward === 1,
      FAIL: reward === 0,
      PARTIAL: reward > 0 && reward < 1,
      UNKNOWN: reward === null,
      INCONCLUSIVE: reward === null,
    }[expected]
    const correct = actual === expected && (!mustFail || detected) && safeReward && primaryUnknown
    results[id] = { digest: digest({ ...fixture, benchmark: undefined }), expected, actual, correct }
    rows.push({
      id,
      task,
      name,
      split,
      category,
      method,
      expected,
      actual,
      coverage,
      critical: !!mustFail,
      detected,
      correct,
    })
  }
  assert.ok(new Set(data.map((d) => d.spec.task)).size === plans.size)
}
if (flags.fixtures) process.exitCode = 0
else {
  const summary = report(rows)
  const comparison = flags.compare ? compare(JSON.parse(readFileSync(flags.compare, 'utf8')), results) : null
  const failures = rows.filter((r) => !r.correct)
  if (flags.json) console.log(JSON.stringify({ benchmark, versions, ...summary, comparison, results }))
  else {
    console.log(benchmark, versions)
    console.log(summary.overall)
    console.log('Expected rows, predicted columns')
    console.table(summary.confusion)
    for (const key of ['bySplit', 'byCategory', 'byMethod']) {
      console.log(key)
      console.table(
        Object.fromEntries(Object.entries(summary[key]).map(([k, { taskAgreement, ...stats }]) => [k, stats])),
      )
    }
    if (comparison) console.log(comparison)
    if (failures.length) console.table(failures.slice(0, 10))
  }
  if (flags.check && (failures.length || comparison?.regressions.length)) process.exitCode = 1
}
