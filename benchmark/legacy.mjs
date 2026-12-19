// Paired historical probes. The pinned commit predates the full corpus.
// Run the old pure fixedCheck alone, without the AI panel or any network.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'
import { evaluate, freezeSpec } from '../core/index.ts'

const revision = '8d36972a3a307f9e78c1df27456599196fbd6388'
const source = execFileSync('git', ['show', `${revision}:evaluate.mjs`], { encoding: 'utf8' })
const body = source.match(/^function fixedCheck\([\s\S]*?^}/m)[0]
const fixed = runInNewContext(`(${body})`)
const name = 'Human_Resources.Get_Work_Shifts'
const row = (WID, Inactive = 'false') => ({ ids: { WID }, data: { Inactive } })
const snapshot = (...records) => ({ [name]: { records, total: records.length, complete: true } })
const before = snapshot(row('A'), row('B'))
const probes = [
  ['same members', 'delta', before, 'PASS'],
  ['reordered', 'delta', snapshot(row('B'), row('A')), 'PASS'],
  ['additional record', 'delta', snapshot(row('A'), row('B'), row('C')), 'FAIL'],
  ['identity replacement', 'delta', snapshot(row('A'), row('C')), 'FAIL'],
  ['duplicate WID', 'delta', snapshot(row('A'), row('A')), 'UNKNOWN'],
  ['unverified count', 'delta', {}, 'UNKNOWN'],
  ['requested status', 'equals', before, 'PASS'],
  ['wrong status', 'equals', snapshot(row('A', 'true'), row('B')), 'FAIL'],
  ['wrong scalar type', 'equals', snapshot(row('A', false), row('B')), 'FAIL'],
  ['stale readback', 'equals', { [name]: { ...before[name], stale: true } }, 'UNKNOWN'],
  ['incomplete page', 'equals', { [name]: { ...before[name], complete: false } }, 'UNKNOWN'],
  ['duplicate target', 'equals', snapshot(row('A'), row('A')), 'UNKNOWN'],
]
const rows = probes.map(([scenario, op, after, expected]) => {
  const membership = op === 'delta'
  const task = membership ? 'Keep the same members.' : 'A must have Inactive equal to the string "false".'
  const legacy = membership ? { delta: 0 } : { target: 'A', field: ['data', 'Inactive'], equals: 'false' }
  const changes = { [name]: { originalCount: 2, currentCount: after[name]?.total ?? 2 } }
  const old = fixed({ criterion: task, resources: [name], ...legacy }, before, after, changes).verdict.toUpperCase()
  const predicate = membership ? { value: 0 } : { wid: 'A', path: ['Inactive'], value: 'false' }
  const criteria = [{ id: 'probe', group: 'probe', objective: task, post: { op, source: name, ...predicate } }]
  const plan = freezeSpec({ tenant: 'synthetic', task, criteria }, before)
  const current = evaluate(plan, { before, after, integrity: 'verified' }).verdict
  return { scenario, expected, old, current }
})
console.table(rows)
for (const key of ['old', 'current']) {
  console.log(key, {
    correct: rows.filter((r) => r[key] === r.expected).length,
    n: rows.length,
    falsePasses: rows.filter((r) => r.expected !== 'PASS' && r[key] === 'PASS').length,
  })
}
assert.ok(rows.every((r) => r.expected === r.current))
