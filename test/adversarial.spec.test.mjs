import test from 'node:test'
import assert from 'node:assert/strict'
import { freezeSpec } from '../core/spec.ts'

const task = 'Activate engineering. Preserve finance.'
const tenant = 'site'
const source = 'Human_Resources.Get_Job_Families'
const wid = 'engineering'
const records = [wid, 'finance'].map((WID) => ({ ids: { WID }, data: { Inactive: true } }))
const before = { [source]: { records, complete: true, total: records.length } }
const activate = { op: 'changedTo', source, wid, path: ['Inactive'], value: false }
const preserve = { op: 'unchanged', source, wid: 'finance' }
const rule = (id, post) => ({ id, group: id, objective: id, post, covers: [id] })
const spec = {
  tenant,
  task,
  requirements: [
    { id: 'activate', quote: 'Activate engineering.' },
    { id: 'protect', quote: 'Preserve finance.' },
  ],
  criteria: [rule('activate', activate), rule('protect', preserve)],
}

test('unchecked obligations, invented requirements and conflicting frozen predicates cannot run', () => {
  const [first, second] = spec.criteria
  const contradict = (post) => [first, { ...second, post }]
  for (const criteria of [
    [first],
    [first, { ...second, covers: ['invented'] }],
    [first, { ...second, pre: [activate] }],
    [first, { ...second, post: { ...activate, op: 'freeform' } }],
    [first, { ...second, post: { ...activate, path: ['constructor', 'prototype'] } }],
    [first, { ...second, post: { ...activate, date: '2025-02-01' } }],
    [first, { ...second, group: first.group, weight: 2 }],
    contradict({ ...activate, value: true }),
    contradict({ ...preserve, wid }),
    contradict({ op: 'deleted', source, wid }),
    contradict({ op: 'absent', source, wid, path: ['Inactive'] }),
  ])
    assert.throws(() => freezeSpec({ ...spec, criteria }, before), JSON.stringify(criteria))
  assert.throws(() => freezeSpec({ ...spec, task: 'Different task' }, before))
  assert.throws(() => freezeSpec({ ...spec, requirements: spec.requirements.concat(spec.requirements) }, before))
  assert.throws(() => freezeSpec(spec, { [source]: { ...before[source], stale: true } }))
  assert.doesNotThrow(() => freezeSpec(spec, before))
})

for (const [label, change, protect] of [
  ['changing a field while preserving the collection', activate, { op: 'collection', source }],
  [
    'creating a record while preserving membership',
    { op: 'created', source, wid: 'new' },
    { op: 'membership', source },
  ],
  ['deleting a record with a zero membership delta', { op: 'deleted', source, wid }, { op: 'delta', source, value: 0 }],
  [
    'creating a link to a required absent record',
    { op: 'link', source, wid, path: ['Parent'], target: source, value: 'finance' },
    { op: 'absent', source, wid: 'finance' },
  ],
])
  test('reject contradictory postconditions before acting — ' + label, () => {
    const criteria = [rule('activate', change), rule('protect', protect)]
    for (const ordering of [criteria, criteria.toReversed()])
      assert.throws(() => freezeSpec({ ...spec, criteria: ordering }, before))
  })
