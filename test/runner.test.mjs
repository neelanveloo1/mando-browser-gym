import { setTenant } from '../browser.mjs'
setTenant('example_dpt1')
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { agents } from '../agents.mjs'
import { connectWorkday } from '../workday.mjs'

const dir = mkdtempSync(join(tmpdir(), 'mando-gym-test-'))
process.env.GYM_DATA = dir
after(() => rmSync(dir, { recursive: true, force: true }))
const gym = await import('../gym.mjs')

test('a provider can only run one of its own advertised model IDs', () => {
  for (const version of ['claude-opus-5-6', 'gpt-not-found', 'constructor', ['gpt-6.2-sol'], null])
    assert.throws(() => gym.start({ task: 'Inspect', model: 'openai', version }, {}, 'fixture'), /Unknown model/)
})

test('missed input is inert, a changed frame requires fresh consent, and Back executes once', async (t) => {
  let view = 'condition',
    count = 0,
    clicks = 0
  const page = {
    isClosed: () => false,
    frames: () => [],
    url: () => 'https://wd2-impl.workday.com/example_dpt1/d/' + view + '.htmld',
    evaluate: (_, point) => (point === undefined ? true : { editable: false, label: 'Remove' }),
    mouse: { click: async () => clicks++ },
    screenshot: async () => Buffer.from(view),
    goBack: async () => {
      count++
      view = 'process'
    },
  }
  t.mock.method(agents, 'openai', async (env) => {
    assert.equal(env.version, 'gpt-6.2-sol')
    const skipped = await env.act({ type: 'type', text: 'ignored text' })
    assert.match(skipped.error, /Typing skipped/)
    await env.code({ code: 'return missingVariable' })
    await env.code({ code: 'return (await workday.call("Get_Job_Families")).total' })
    await env.act({ type: 'click', x: 4, y: 10 })
    await env.act({ type: 'click', button: 'back' })
    return 'done'
  })
  const task = { task: 'inspect', model: 'openai', version: 'gpt-6.2-sol', code: false }
  const id = gym.start(task, page, 'fixture', async () => ({ records: [], pages: 1, total: 5 }))
  const [r] = gym.runs
  async function until(ok) {
    for (let n = 0; n < 300 && !ok(); n++) await wait(10)
    assert(ok())
  }
  await until(() => r.pending)
  assert.equal(r.steps[0].type, 'blocked')
  assert(JSON.parse(r.steps[1].output).error)
  assert.equal(JSON.parse(r.steps[2].output).value, 5)
  assert(!JSON.stringify(r).includes('ignored text'))
  const stale = r.pending.token
  page.screenshot = async () => Buffer.from('redrawn ' + view)
  gym.decide(id, stale)
  await until(() => r.pending?.refreshed)
  assert.throws(() => gym.decide(id, stale), /expired/)
  assert.equal(count, 0)
  assert.equal(clicks, 0)
  gym.decide(id, r.pending.token)
  await until(() => r.end)
  assert.equal(count, 1)
  assert.equal(clicks, 1)
  assert.deepEqual(
    r.approvals.map((a) => a.source),
    ['gym-browser', 'gym-browser'],
  )
  assert.equal(
    r.approvals.reduce((sum, a) => sum + a.waitMs, 0),
    r.waitMs,
  )
  assert.equal(r.result, 'done')
  assert.equal(r.steps.at(-1).type, 'history')
  assert(gym.needsBaseline())
  assert.throws(() => gym.start({ task: 'again', model: 'openai' }, page, 'fixture'), /starting state/)
})

test('a run can continue after 340 recorded steps and preserve a long script intact', async (t) => {
  const script = 'return "' + 'z'.repeat(8000) + '"'
  const page = {
    isClosed: () => false,
    frames: () => [],
    url: () => 'https://impl.workday.com/example_dpt1/d/home.htmld',
    evaluate: () => true,
    screenshot: () => Buffer.from('page'),
  }
  t.mock.method(agents, 'openai', async (env) => {
    for (let i = 0; i < 341; i++) await env.act({ type: 'screenshot' })
    return await env.code({ code: script })
  })
  gym.start({ task: 'Inspect', model: 'openai', baseline: true }, page, 'fixture')
  while (gym.active) await wait(10, undefined, { signal: t.signal })
  const [run] = gym.runs
  assert.equal(run.error, undefined)
  assert.equal(run.frame, 342)
  assert.equal(run.steps.at(-1).code, script)
  assert.equal(JSON.parse(run.result).value.length, 8000)
})

for (const redirected of [false, true]) {
  test('OK click executes once during ' + (redirected ? 'sign-out' : 'a slow repaint'), async (t) => {
    let clicks = 0,
      loading = 0,
      frames = 0
    const page = {
      isClosed: () => false,
      frames: () => [],
      url: () => 'https://impl.workday.com/example_dpt1/' + (redirected && clicks ? 'login.htmld' : 'd/home.htmld'),
      evaluate: (_, point) => (point ? { label: 'OK' } : !clicks || ++loading > 2),
      mouse: { click: () => clicks++ },
      screenshot: () => Buffer.from(String(++frames)),
    }
    t.mock.method(agents, 'openai', async (env) => {
      await env.act({ type: 'click', x: 10, y: 12 })
      return 'done'
    })
    gym.start({ task: 'Save', model: 'openai', baseline: true }, page, 'fixture')
    while (gym.active) await wait(10, undefined, { signal: t.signal })
    const [run] = gym.runs
    assert.equal(clicks, 1)
    // A completed run captures the starting screen, the click and the final observation.
    assert.equal(frames, redirected ? 1 : 3)
    assert.equal(!!run.steps[0].uncertain, redirected)
    if (redirected) assert.match(run.error, /may have taken effect/)
    else assert.equal(run.result, 'done')
  })
}

for (const phase of ['approval capture', 'final readiness check']) {
  test('no dispatch after ' + phase, { timeout: 4000 }, async (t) => {
    let checking = false,
      clicks = 0
    const stop = () => gym.decide(gym.active.r.id, null, true)
    const page = {
      isClosed: () => false,
      frames: () => [],
      url: () => 'https://impl.workday.com/example_dpt1/d/home.htmld',
      screenshot() {
        if (checking && phase === 'approval capture') stop()
        return Buffer.from('page')
      },
      evaluate(_, point) {
        if (point) {
          checking = true
          return { label: 'Settings' }
        }
        if (checking && phase === 'final readiness check') stop()
        return true
      },
      mouse: { click: () => clicks++ },
    }
    t.mock.method(agents, 'openai', async (env) => {
      if (phase === 'approval capture') {
        checking = true
        await env.approve('Review')
      }
      await env.act({ type: 'click', x: 10, y: 12 })
    })
    gym.start({ task: 'Inspect', model: 'openai', baseline: true }, page, 'fixture', async () => ({ total: 1 }))
    while (gym.active) await wait(10, undefined, { signal: t.signal })
    const [run] = gym.runs
    assert.equal(clicks, 0)
    assert.equal(run.pending, undefined)
    assert.equal(run.error, 'Stopped by reviewer.')
  })
}

test('a lost write response stops the run and preserves the attempt in replay', async (t) => {
  const page = {
    isClosed: () => false,
    frames: () => [],
    url: () => 'https://wd2-impl.workday.com/example_dpt1/d/home.htmld',
    evaluate: () => true,
    screenshot: () => Buffer.from('page'),
  }
  t.mock.method(agents, 'openai', async (env) => {
    await env.code({
      code: 'return workday.call("Put_Training_Type",{body:{Training_Type_Data:{Training_Type_Name:"Orientation"}}})',
    })
    return 'unexpected continuation'
  })
  gym.start(
    { task: 'Test', model: 'openai', baseline: true },
    page,
    'fixture',
    async (operation, request, signal, trace, hooks) => {
      trace.push({ kind: 'write', operation, request, status: 'unverified' })
      hooks.update(trace)
      return { error: 'unknown' }
    },
  )
  while (gym.active) await wait(10, undefined, { signal: t.signal })
  const [run] = gym.runs
  assert.match(run.error, /Unverified API write/)
  assert.equal(run.steps.at(-1).apiWrites, 1)
  assert.match(run.steps.at(-1).output, /Orientation/)
  assert.equal(run.result, undefined)
})

const comparisonPage = {
  frames: () => [],
  isClosed: () => false,
  url: () => 'https://wd2-impl.workday.com/example_dpt1/d/home.htmld',
  evaluate: (_, point) => (point === undefined ? true : { label: 'Delete test record' }),
  screenshot: () => Buffer.from('schedule'),
}
const scoped = { task: 'Fix the summer hours', model: 'openai', scope: 'auto', baseline: true }
const paged = (records) => ({ total: records.length, pages: 1, records })

test('a mismatched baseline blocks every adapter before billing, even with manual confirmation', async (t) => {
  const { GymError } = await import('../browser.mjs')
  for (const model of Object.keys(agents)) {
    const spy = t.mock.method(agents, model, async () => 'should not run')
    const ops = []
    gym.start(
      { ...scoped, model },
      comparisonPage,
      'fixture',
      async () => paged([]),
      async ({ op }) => {
        ops.push(op)
        if (op === 'list') return { resources: ['Human_Resources.Get_Work_Schedule_Calendars'] }
        if (op === 'compare') throw new GymError('Baseline changed')
      },
      async () => comparisonPage,
    )
    while (gym.active) await wait(5, undefined, { signal: t.signal })
    assert.deepEqual(ops, ['acquire', 'list', 'compare', 'release'])
    assert.equal(spy.mock.callCount(), 0)
    assert.equal(gym.runs[0].reset.status, 'blocked')
    assert.equal(gym.runs[0].error, 'Baseline changed')
    assert.equal(gym.runs[0].meter, undefined)
  }
})

test(
  'cleanup has a separate context, every input needs approval, and the task result survives',
  { timeout: 5000 },
  async (t) => {
    const ops = [],
      records = []
    const page = { ...comparisonPage, mouse: { click: () => records.pop() } }
    const workday = async (name, options, signal, trace, hooks) => {
      if (name.includes('Get_')) return paged(name.endsWith('Calendars') ? structuredClone(records) : [])
      await hooks.authorize({ operation: name, review: false })
      const ids = { WID: 'created' }
      records.push({ ids, data: { Name: 'Testing calendar' } })
      const response = { Work_Schedule_Calendar_Reference: { ids } }
      trace.push({ kind: 'write', status: 'confirmed', operation: name, response })
      hooks.update(trace)
      return { saved: true, response }
    }
    let calls = 0
    t.mock.method(agents, 'openai', async (env) => {
      assert.equal(env.version, 'gpt-6.1-terra')
      env.usage({ input_tokens: 1000, output_tokens: 1000 })
      if (++calls === 1) {
        assert.equal(env.task, scoped.task)
        await env.code({
          code: 'return workday.call("Put_Work_Schedule_Calendar",{body:{"@Add_Only":true,Work_Schedule_Calendar_Data:{Name:"Testing calendar"}}})',
        })
        return 'Original answer'
      }
      assert.match(env.task, /Testing calendar/)
      assert(!env.task.includes(scoped.task))
      assert(JSON.parse(await env.code({ code: 'return 1' })).error)
      await env.act({ type: 'click', x: 10, y: 10 })
      return 'Cleanup complete'
    })
    const id = gym.start(
      { ...scoped, version: 'gpt-6.1-terra' },
      page,
      'fixture',
      workday,
      async ({ op }) => {
        ops.push(op)
        return { resources: [] }
      },
      async () => page,
    )
    const [run] = gym.runs
    const approved = new Set()
    while (gym.active) {
      if (run.pending && !approved.has(run.pending.token)) {
        assert.equal(records.length, run.pending.confirm ? 0 : 1)
        assert.equal(run.result, 'Original answer')
        assert.equal(run.reset.status, 'restoring')
        approved.add(run.pending.token)
        gym.decide(id, run.pending.token)
      }
      await wait(5, undefined, { signal: t.signal })
    }
    assert.deepEqual(ops, ['acquire', 'list', 'compare', 'compare', 'verified', 'verified', 'release'])
    assert.equal(run.reset.status, 'reviewed')
    assert.equal(calls, 2)
    assert.equal(approved.size, 3)
    assert.deepEqual(
      run.approvals.map((a) => a.decision),
      Array(3).fill('approved'),
    )
    assert.deepEqual(
      run.meter.usage.map((u) => u.phase),
      ['task', 'cleanup'],
    )
    assert.equal(run.reset.taskSteps, 1)
    assert.equal(run.result, 'Original answer')
    assert.equal(run.reset.taskUsd, 0.006)
    assert.equal(run.meter.usd, 2 * run.reset.taskUsd)
    assert.match(run.steps.at(-1).action, /Reset · Click/)
  },
)

test('a provider failure still restores a confirmed edit without prompting another model', async (t) => {
  let name = 'Morning'
  const workday = async (operation, options, signal, trace, hooks) => {
    const ids = { WID: 'before' }
    if (operation.includes('Get_')) return paged(operation.endsWith('Calendars') ? [{ ids, data: { Name: name } }] : [])
    await hooks.authorize({ operation, review: false })
    name = options.body.Work_Schedule_Calendar_Data.Name
    const response = { Work_Schedule_Calendar_Reference: { ids } }
    trace.push({ operation, kind: 'write', status: 'confirmed', response })
    hooks.update?.(trace)
    return { saved: true, response }
  }
  const spy = t.mock.method(agents, 'openai', async (env) => {
    await env.code({
      code: 'return workday.call("Put_Work_Schedule_Calendar",{body:{Work_Schedule_Calendar_Reference:{type:"WID",id:"before"},Work_Schedule_Calendar_Data:{Name:"Later"}}})',
    })
    throw Object.assign(Error('cutoff'), { status: 429 })
  })
  gym.start(
    scoped,
    comparisonPage,
    'fixture',
    workday,
    async () => ({ resources: [] }),
    async () => comparisonPage,
  )
  while (gym.active) await wait(5, undefined, { signal: t.signal })
  const [run] = gym.runs
  assert.equal(run.reset.status, 'verified')
  assert.match(run.error, /limit/)
  assert.equal(name, 'Morning')
  assert.equal(spy.mock.callCount(), 1)
  assert.match(run.steps.at(-1).action, /Reset · Submitted/)
})

test(
  'reset skips uncheckpointed OK and distinguishes provider and API review in the replay',
  { timeout: 5000 },
  async (t) => {
    const page = { ...comparisonPage, evaluate: (_, point) => (point === undefined ? true : { label: 'OK' }) }
    t.mock.method(agents, 'openai', async (env) => {
      const blocked = await env.act({ type: 'click', x: 20, y: 10 })
      assert.match(blocked.error, /checkpoint/)
      await env.approve('Provider check')
      await env.code({ code: 'return workday.call("Payroll.Get_Period_Schedules")' })
      return 'Done'
    })
    const read = connectWorkday(page.url(), 'example_dpt1', { user: 'fixture', password: 'fixture' })
    const request = t.mock.method(
      globalThis,
      'fetch',
      async () =>
        new Response(
          '<Envelope><Body><Get_Period_Schedules_Response><Response_Results><Total_Results>0</Total_Results><Total_Pages>0</Total_Pages></Response_Results></Get_Period_Schedules_Response></Body></Envelope>',
        ),
    )
    const id = gym.start(
      scoped,
      page,
      'fixture',
      read,
      async () => ({ resources: [] }),
      async () => page,
    )
    const [run] = gym.runs
    while (gym.active) {
      if (run.pending) gym.decide(id, run.pending.token)
      await wait(5, undefined, { signal: t.signal })
    }
    assert.equal(run.result, 'Done')
    assert.equal(request.mock.callCount(), 1)
    assert.equal(JSON.parse(run.steps[1].output).calls[0].approved, true)
    assert.equal(run.steps[0].type, 'blocked')
    assert.deepEqual(
      run.approvals.map((a) => a.source),
      ['provider', 'gym-api'],
    )
  },
)

test('a runner exception records its class, closes the run and releases the reservation without leaking details', async (t) => {
  const ops = []
  t.mock.method(agents, 'openai', async () => {
    throw new TypeError('sensitive value')
  })
  const log = t.mock.method(console, 'info', () => {})
  gym.start({ ...scoped, scope: '' }, comparisonPage, 'fixture', null, async ({ op }) => ops.push(op))
  while (gym.active) await wait(5, undefined, { signal: t.signal })
  const [run] = gym.runs
  assert.ok(run.end)
  assert.equal(run.failureKind, 'runner')
  assert.match(run.error, /TypeError/)
  assert.doesNotMatch(JSON.stringify(run), /sensitive value/)
  assert.deepEqual(ops, ['acquire', 'release'])
  const [event] = log.mock.calls[0].arguments
  assert.equal(JSON.parse(event).outcome, 'runner')
  assert.doesNotMatch(event, /fixture|sensitive|summer|example_dpt1/)
})

for (const channel of ['api', 'browser'])
  test('Keep changes checks ownership after approval before ' + channel + ' dispatch', { timeout: 5000 }, async (t) => {
    let writes = 0
    const page = { ...comparisonPage, mouse: { click: () => writes++ } }
    const workday = async (name, options, signal, trace, hooks) => {
      await hooks.authorize({ service: 'Example', operation: 'Change', options, review: true, write: true })
      writes++
    }
    const ops = []
    const guard = async ({ op, channel: kind }) => {
      ops.push([op, kind])
      if (op === 'protect') throw Error('lease lost')
    }
    t.mock.method(agents, 'openai', async (env) => {
      if (channel === 'api') await env.code({ code: 'return workday.call("Put_Job_Family",{})' })
      else await env.act({ type: 'click', x: 10, y: 10 })
      return 'Done'
    })
    const id = gym.start({ ...scoped, scope: '' }, page, 'fixture', workday, guard)
    const [run] = gym.runs
    while (gym.active) {
      if (run.pending) gym.decide(id, run.pending.token)
      await wait(5, undefined, { signal: t.signal })
    }
    assert.equal(run.approvals[0]?.decision, 'approved')
    assert.deepEqual(ops, [
      ['acquire', undefined],
      ['protect', channel],
      ['release', undefined],
    ])
    assert.match(run.error, /reservation/)
    assert.equal(writes, 0)
  })

test('a navigation target that turns into Delete during the reservation check is skipped', async (t) => {
  let changed = false
  const click = t.mock.fn()
  const page = {
    ...comparisonPage,
    mouse: { click },
    evaluate: (_, point) => (point === undefined ? true : { label: changed ? 'Delete' : 'Back' }),
  }
  t.mock.method(agents, 'openai', async (env) => {
    await env.act({ type: 'click', x: 10, y: 10 })
    return 'Skipped'
  })
  gym.start({ ...scoped, scope: '' }, page, 'fixture', null, async ({ op }) => {
    if (op === 'fence') changed = true
  })
  while (gym.active) await wait(5, undefined, { signal: t.signal })
  assert(changed)
  assert.equal(click.mock.callCount(), 0)
  assert.match(gym.runs[0].steps[0].action, /target changed/)
})
