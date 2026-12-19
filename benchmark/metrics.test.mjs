import test from 'node:test'
import assert from 'node:assert/strict'
import { metrics, report, compare } from './metrics.mjs'
import { dataset } from './data.mjs'

test('wrong and unsupported passes, missed positives and abstentions have distinct denominators', () => {
  const rows = [
    ['PASS', 'PASS'],
    ['PASS', 'UNKNOWN'],
    ['FAIL', 'PASS'],
    ['FAIL', 'FAIL'],
    ['PARTIAL', 'PARTIAL'],
    ['UNKNOWN', 'PASS'],
    ['INCONCLUSIVE', 'INCONCLUSIVE'],
  ].map(([expected, actual], i) => ({
    task: `t${i}`,
    expected,
    actual,
    correct: expected === actual,
    coverage: i < 3 ? 1 : 0,
    critical: expected === 'FAIL',
    detected: actual === 'FAIL',
  }))
  const r = report(rows)
  assert.equal(r.overall.precision, 0.333333)
  assert.equal(r.overall.recall, 0.5)
  assert.equal(r.overall.falsePositiveRate, 0.333333)
  assert.equal(r.overall.falseNegativeRate, 0.5)
  assert.equal(r.overall.abstentionRate, 0.285714)
  assert.equal(r.overall.evidenceCoverage, 0.428571)
  assert.equal(r.overall.criticalDetection, 0.5)
  assert.equal(r.overall.unsafePasses, 1)
  assert.equal(r.confusion.PASS.UNKNOWN, 1)
  assert.equal(r.overall.errors, 3)
  assert.equal(metrics(rows.slice(3)).precision, 0)
  assert.equal(metrics(rows.slice(-1)).precision, null)
})

test('history ignores relabelled inputs, flags regressions and refuses disjoint sets', () => {
  const results = { a: { digest: 'a', correct: true }, b: { digest: 'b', correct: false } }
  const next = { a: { digest: 'a', correct: false }, b: { digest: 'c', correct: true } }
  assert.deepEqual(compare({ results }, next), { compared: 1, regressions: ['a'], fixes: [] })
  assert.throws(() => compare({ results }, {}))
})

test('corpus has disjoint categories, unique scenarios, rationales and critical labels', () => {
  const data = Array.from(dataset())
  assert.ok(data.length >= 500)
  assert.ok(new Set(data.map((f) => f.spec.task)).size >= 100)
  assert.equal(new Set(data.map((f) => f.id)).size, data.length)
  for (const rows of Object.values(Object.groupBy(data, (f) => f.category)))
    assert.equal(new Set(rows.map((r) => r.split)).size, 1)
  for (const row of data) {
    assert.ok(row.rationale && row.evidence.before && row.evidence.after)
    assert.equal(!!row.mustFail, row.expected === 'FAIL')
  }
})
