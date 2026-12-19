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
    if (!env.png) {
      assert.match(await env.code({ code: 'return workday.call("Changes")' }), /Only schema/)
      return JSON.stringify(
        ['Name', 'Other', 'Baseline', 'Size', 'Other list', 'No baseline', 'Wrong count', 'Key', 'Wrong row'].map(
          (criterion, i) => ({
            criterion,
            resource: i === 5 ? 'Get_Unknown' : i === 6 ? 'Get_Other' : 'Get_Job_Families',
            ...(i >= 3 && i <= 6 && { delta: 0 }),
          }),
        ),
      )
    }
    for (const name of ['Put_Job_Family', 'REST.PATCH a/v1/b', 'RaaS.Report']) {
      assert.match(await env.code({ code: 'return workday.call("' + name + '")' }), /Only nonsensitive/)
    }
    await env.code({
      code: 'await workday.call("Changes");await workday.call("Get_Job_Families");return "Invented value"',
    })
    return JSON.stringify(
      ['Observed value', 'Invented value', 'Previous value', '', '', '', '', 'currentCount', 'Observed value'].map(
        (quote, i) => ({
          read: [4, 4, 1, 1, 2, 3, 2, 1, 4][i],
          path: [i === 8 ? 1 : 0, 'name'],
          reason: 'check',
          verdict: 'pass',
          quote,
        }),
      ),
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
        'Human_Resources.Get_Job_Families': {
          originalCount: 3,
          currentCount: 3,
          changed: [{ before: { name: 'Previous value' }, after: { name: 'New value' } }],
        },
        Get_Other: { originalCount: 3, currentCount: 2, changed: [] },
        Get_Unknown: { originalCount: null, currentCount: 2, changed: [] },
      }),
    },
    new AbortController().signal,
  )
  assert.deepEqual(reads, ['Get_Job_Families'])
  const v = snapshot(run).evaluation
  assert.equal(v.verdict, 'fail')
  assert.deepEqual(
    v.checks.map((c) => c.verdict),
    ['pass', 'unknown', 'unknown', 'pass', 'unknown', 'unknown', 'fail', 'unknown', 'unknown'],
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

test('targets follow the original record across a name swap, and totals use the full collection', async (t) => {
  const run = { task: 'Activate Engineering and keep exactly two families' }
  const resource = 'Get_Job_Families'
  const rows = ['Engineering', 'Finance'].map((name) => ({ name, data: { Inactive: name === 'Engineering' } }))
  t.mock.method(agents, 'claude', async (env) => {
    await env.code({ code: 'return workday.call("Changes")' })
    const citation = { read: 1, reason: 'active', verdict: 'pass', path: [1, 'data', 'Inactive'], quote: 'false' }
    return JSON.stringify([citation, citation, citation])
  })
  await evaluate(
    run,
    'claude',
    'fixture',
    null,
    null,
    {
      changes: async () => ({
        [resource]: {
          originalCount: 2,
          currentCount: 2,
          changed: rows.map((before, i) => ({ before, after: { ...before, name: rows[1 - i].name } })),
        },
      }),
    },
    new AbortController().signal,
    [
      { criterion: 'Engineering active', resource, target: 'Engineering' },
      { criterion: 'Finance active', resource, target: 'Finance' },
      { criterion: 'Exactly two', resource, total: 2 },
    ],
  )
  assert.deepEqual(
    run.evaluation.checks.map((c) => c.verdict),
    ['unknown', 'pass', 'pass'],
  )
})
