import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate } from '../evaluate.mjs'
import { agents } from '../agents.mjs'
import { snapshot } from '../public/runs.js'

test('judge has neither actor history nor writes, and cannot cite generated or baseline-only facts', async (t) => {
  const run = { task: 'Rename the group and preserve assignments', steps: [], result: 'SECRET ANSWER' }
  const reads = []
  const backend = async (name) => {
    reads.push(name)
    return { records: [{ name: 'Observed value' }] }
  }
  t.mock.method(agents, 'claude', async (env) => {
    assert(!env.act && !env.audit.includes('SECRET ANSWER'))
    if (!env.png) return '["Name","Other","Baseline","Size","Old size","Invented size"]'
    for (const name of ['Put_Job_Family', 'REST.PATCH a/v1/b', 'RaaS.Report']) {
      assert.match(await env.code({ code: 'return workday.call("' + name + '")' }), /Only nonsensitive/)
    }
    await env.code({
      code: 'await workday.call("Changes");await workday.call("Get_Job_Families");return "Invented value"',
    })
    return JSON.stringify(
      [
        'Observed value',
        'Invented value',
        'Previous value',
        '"originalCount":3,"currentCount":3',
        '"originalCount":3',
        '"originalCount":3,"currentCount":4',
      ].map((quote) => ({
        reason: 'check',
        verdict: 'pass',
        quote,
      })),
    )
  })
  await evaluate(
    run,
    'claude',
    'key',
    Buffer.alloc(0),
    backend,
    {
      changes: async () => ({
        example: { originalCount: 3, currentCount: 3, changed: [{ before: 'Previous value', after: 'New value' }] },
      }),
    },
    new AbortController().signal,
  )
  assert.deepEqual(reads, ['Get_Job_Families'])
  const v = snapshot(run).evaluation
  assert.equal(v.verdict, 'unknown')
  assert.deepEqual(
    v.checks.map((c) => c.verdict),
    ['pass', 'unknown', 'unknown', 'pass', 'unknown', 'unknown'],
  )
  assert.equal(run.review, undefined)
})
test('missing criteria or an interrupted evaluator preserve the human review and never pass', async (t) => {
  const run = { task: 'Any task', review: { verdict: 'fail' } }
  t.mock.method(agents, 'openai', async () => '[]')
  await evaluate(run, 'openai', 'key', null, null, null, new AbortController().signal, ['a'])
  assert.equal(run.evaluation.verdict, 'unknown')
  assert.equal(run.review.verdict, 'fail')
})
