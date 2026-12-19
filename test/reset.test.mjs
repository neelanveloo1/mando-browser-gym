import { resetPlan, resolve, search } from '../workday-schema.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { snapshot, beginReset, digest, replayEvidence, recordChanges } from '../reset.mjs'
import { sameTask, snapshot as archive } from '../public/runs.js'

const signal = new AbortController().signal
const item = (WID, Name) => ({ ids: { WID }, data: { Name } })
const page = (...records) => ({ records, total: records.length, pages: 1 })
const original = item('calendar', 'Original')
original.data.Day_Breaker_Reference = { name: 'Midnight', ids: { WID: 'time' } }
const group = item('group', 'Existing group')
const request = { task: 'Change a schedule', tenant: 'test', model: 'claude' }

async function fixture() {
  const r = { ...request, reset: { scope: 'auto' }, steps: [] }
  const calls = [],
    approvals = [],
    calendars = [structuredClone(original)]
  let onSave = () => {}
  const confirm = async ({ op }) =>
    op === 'list' ? { resources: ['Human_Resources.Get_Work_Schedule_Calendars'] } : calls.push(op)
  const workday = async (operation, options, _, trace, hooks) => {
    operation = operation.split('.').at(-1)
    if (operation === 'Get_Work_Schedule_Calendars') return page(...structuredClone(calendars))
    if (operation === 'Get_Work_Schedule_Calendar_Groups') return page(group)
    assert.equal(operation, 'Put_Work_Schedule_Calendar')
    await hooks.authorize({ review: false })
    calls.push(options.body)
    const ref = options.body.Work_Schedule_Calendar_Reference
    if (options.body.Work_Schedule_Calendar_Data.Name === 'Original') {
      assert.deepEqual(ref, { type: 'WID', id: 'calendar' })
      assert.deepEqual(options.body.Work_Schedule_Calendar_Data.Day_Breaker_Reference, { type: 'WID', id: 'time' })
      onSave()
    } else calendars[0].data.Name = 'Later'
    return { saved: true, response: { Work_Schedule_Calendar_Reference: { ids: original.ids } } }
  }
  const { dispatch, restore, capture } = await beginReset(r, workday, confirm, signal, {
    observe: async () => Buffer.from('start'),
  })
  return {
    r,
    calls,
    approvals,
    calendars,
    capture,
    dispatch,
    change: () =>
      dispatch(
        'Put_Work_Schedule_Calendar',
        {
          body: {
            Work_Schedule_Calendar_Reference: { type: 'WID', id: 'calendar' },
            Work_Schedule_Calendar_Data: { Name: 'Later' },
          },
        },
        signal,
        [],
        { authorize: async () => {} },
      ),
    restore: (opts = {}) =>
      restore({ signal, approve: async (action) => approvals.push(action), record: () => {}, ...opts }),
    onSave: (fn) => {
      onSave = fn
    },
  }
}

test('snapshot uses every page, stable ordering and strict IDs, record counts and access', async () => {
  const get = (fn) => snapshot(resetPlan('Put_Training_Type'), fn, signal)
  const start = await get(async (_, { page }) => ({ pages: 2, total: 2, records: [page === 1 ? group : original] }))
  assert.equal(start.fingerprint, (await get(async () => page(original, group))).fingerprint)
  for (const bad of [
    { error: 'Permission denied' },
    { ...page(original), total: 2 },
    page(original, original),
    page({ ids: { WID: 'A' }, data: {} }),
    page({ ids: {}, data: { Name: 'X' } }),
    { total: 0, pages: 2, records: [] },
  ])
    await assert.rejects(
      get(async () => bad),
      /Cannot read complete records/,
    )
})

test('reset only restores a confirmed WID and verifies readback after a stop', async () => {
  const f = await fixture()
  await f.change()
  f.onSave(() => {
    f.calendars[0] = original
  })
  await f.restore({ stopped: true })
  assert.equal(f.r.reset.status, 'verified')
  assert.equal(f.calls.at(-1), 'verified')
  assert.equal(f.approvals.length, 0)
  assert.equal(f.calls.at(-2).Work_Schedule_Calendar_Data.Name, 'Original')
  assert(!JSON.stringify(archive(f.r)).includes('Midnight'))
  assert.deepEqual(archive(f.r).diff[0].rows[0].fields, [{path: ['Name'], before: 'Original', after: 'Later'}])
  assert(!sameTask(f.r, request))
  assert(sameTask(f.r, { ...request, reset: { scope: 'auto', fingerprint: 'other' } }))
  assert(sameTask(f.r, archive(f.r)))
})

test('replay differences preserve missing, falsy and nested values, and exclude unchanged fields', () => {
  const collection = (data) => ({ rows: new Map(Object.entries(data).map(([id, data]) => [id, { id, data }])) })
  const a = collection({ a: { keep: 'private', flags: [false], old: null }, b: { Name: 'removed' } })
  const b = collection({ a: { keep: 'private', flags: [true], added: 0 }, c: { Name: 'created' } })
  const r = {}
  recordChanges(r, 'Service.Get_Test', a, b, true)
  const [{ rows, late }] = JSON.parse(JSON.stringify(r.diff))
  assert(late)
  assert.deepEqual(rows.map((row) => row.kind), ['Edited', 'Removed', 'Created'])
  assert.deepEqual(rows[0].fields, [
    {path: ['flags','0'], before: false, after: true},
    {path: ['old'], before: null},
    {path: ['added'], after: 0},
  ])
  assert.deepEqual(rows[1].fields, [{path: ['Name'], before: 'removed'}])
  assert.deepEqual(rows[2].fields, [{path: ['Name'], after: 'created'}])
})

test('a racing edit between save and readback never becomes the gym’s receipt', async () => {
  for (const field of ['Description', 'Assessment_Category_Name', null]) {
    const row = {
      ids: { WID: 'r' },
      data: { ID: 'a', Assessment_Category_Name: 'old', Description: 'original', Inactive: '0' },
    }
    const trace = []
    let saves = 0
    const workday = async (op, { body }, s, calls, hooks) => {
      if (op.includes('Get_')) return page(structuredClone(row))
      await hooks.authorize({ review: false })
      saves++
      Object.assign(row.data, body.Recruiting_Assessment_Category_Data, { Inactive: '0' })
      if (field) row.data[field] = 'external'
      calls.push({ kind: 'write', status: 'confirmed' })
      return { saved: true, response: { Recruiting_Assessment_Category_Reference: { ids: row.ids } } }
    }
    const reset = await beginReset(
      { ...request, steps: [], reset: {} },
      workday,
      async () => ({ resources: [] }),
      signal,
    )
    const res = await reset.dispatch(
      'Put_Recruiting_Assessment_Category',
      {
        body: {
          Recruiting_Assessment_Category_Reference: { type: 'WID', id: 'r' },
          Recruiting_Assessment_Category_Data: { Assessment_Category_Name: 'new', Inactive: false },
        },
      },
      signal,
      trace,
      { authorize: async () => {} },
    )
    if (field) {
      assert(res.uncertain)
      assert.equal(trace[0].status, 'unverified')
      await assert.rejects(reset.restore({ signal }), /changed|unverified/)
      assert.equal(row.data[field], 'external')
      assert.equal(saves, 1)
    } else {
      assert(res.saved)
      await reset.restore({ signal, record: () => {} })
      assert.equal(row.data.Assessment_Category_Name, 'old')
    }
  }
})

test('successful save responses cannot stand in for readback', async () => {
  const f = await fixture()
  await f.change()
  await assert.rejects(f.restore(), /differs/)
  assert(!f.calls.includes('verified'))
})

test('never overwrite external edits, recreate deleted originals or dispatch unrelated writes', async () => {
  for (const kind of ['missing', 'external', 'during']) {
    const f = await fixture()
    const denied = await f.dispatch('Hire_Employee', {}, signal, [], {})
    assert.match(denied.error, /checkpoint/)
    if (kind === 'missing') f.calendars.pop()
    else {
      if (kind === 'during') await f.change()
      f.calendars[0].data.Name = 'Outside edit'
    }
    await assert.rejects(f.restore(), /missing|changed/)
    assert.equal(f.calls.length, kind === 'during' ? 2 : 1)
    assert.equal(f.approvals.length, 0)
  }
})

test('a new calendar requires provenance, reviewer permission, a stable target and exact removal', async () => {
  for (const kind of ['unknown', 'drift', 'ignored', 'removed']) {
    const f = await fixture()
    f.calendars.push(item('new', 'Day shift'))
    f.r.steps.push({ type: 'type', action: 'Type “Day shift”' })
    if (kind !== 'unknown') await f.capture({ before: 'No Day shift', restore: 'Remove Day shift' })
    const result = f.restore({
      remove: async (targets, check) => {
        assert.match(f.approvals.at(-1), /metered/)
        assert.deepEqual(targets, ['Work Schedule Calendar “Day shift” (new)'])
        if (kind === 'drift') f.calendars[1].data.Name = 'Concurrent edit'
        await check()
        if (kind === 'removed') f.calendars.pop()
      },
    })
    if (kind === 'removed') await result
    else await assert.rejects(result, /changed|differs/)
    assert.equal(f.calls.includes('verified'), kind === 'removed')
  }
})

test('every inferred pair resolves back to the same write in the same service', () => {
  const services = new Set()
  for (const name of search().filter((n) => n.startsWith('Put_'))) {
    for (const service of resolve(name).choices) {
      const plan = resetPlan(service + '.' + name)
      if (!plan) continue
      assert.equal(plan.write, service + '.' + name)
      assert.equal(resetPlan(plan.read), plan)
      assert.equal(resolve(plan.read).service, service)
      services.add(service)
    }
  }
  assert(services.size > 1)
  assert.equal(resetPlan('Put_Cost_Center').read, 'Financial_Management.Get_Cost_Centers')
})

for (const late of [true, false])
  test('multi-area reset with late discovery = ' + late, async () => {
    const r = { ...request, steps: [], task: 'Reorganize the pilot', reset: { scope: 'auto' } }
    const rows = new Map([
      ['Job_Family', item('job', 'Original family')],
      ['Compensation_Grade', item('grade', 'Original grade')],
    ])
    const calls = [],
      pins = []
    const checkpoint = async (message) => {
      if (message.op === 'list') return { resources: [] }
      pins.push(message)
    }
    const workday = async (name, { body }, s, trace, hooks) => {
      const { type, ref, data } = resetPlan(name)
      const row = rows.get(type)
      if (!body) return page(structuredClone(row))
      await hooks.authorize({ review: false })
      assert.deepEqual(body[ref], { type: 'WID', id: row.ids.WID })
      row.data = body[data]
      if (late && row.data.Name === 'New Job_Family') rows.get('Compensation_Grade').data.Name = 'Indirect edit'
      calls.push(row.data.Name)
      return { saved: true, response: { [ref]: { ids: row.ids } } }
    }
    const reset = await beginReset(r, workday, checkpoint, signal)
    assert.equal(pins.length, 0)
    if (!late) await reset.capture({ read: 'Get_Compensation_Grades' })
    for (const [type, row] of rows) {
      const body = {
        [type + '_Reference']: { type: 'WID', id: row.ids.WID },
        [type + '_Data']: { Name: 'New ' + type },
      }
      const response = await reset.dispatch('Put_' + type, { body }, signal, [], { authorize: async () => {} })
      assert(response.saved)
    }
    const review = []
    await reset.restore({
      signal,
      record: () => {},
      approve: async (text) => {
        review.push(text)
        rows.get('Compensation_Grade').data.Name = 'Original grade'
      },
    })
    assert.deepEqual(calls, [
      'New Job_Family',
      'New Compensation_Grade',
      late ? 'Indirect edit' : 'Original grade',
      'Original family',
    ])
    assert.equal(r.reset.status, late ? 'reviewed' : 'verified')
    assert.equal(!!r.reset.fingerprint, !late)
    if (late) assert.match(review[0], /No pre-edit baseline.*Compensation_Grades/)
    assert.deepEqual(
      pins.map((p) => p.op),
      late
        ? ['compare', 'compare', 'discover', 'verified', 'verified']
        : ['compare', 'compare', 'verified', 'verified'],
    )
    assert(!JSON.stringify(pins).includes('Original'))
    assert(!JSON.stringify(pins).includes(r.task))
    assert.deepEqual(r.reset.resources, ['Compensation.Get_Compensation_Grades', 'Human_Resources.Get_Job_Families'])
  })

test('a save without a proven identity blocks further writes and cannot pass as unchanged', async () => {
  const r = { ...request, steps: [], reset: {} },
    trace = []
  const workday = async (name) => {
    if (name.includes('Get_')) return page(group)
    trace.push({ kind: 'write', status: 'confirmed' })
    return { saved: true, response: {} }
  }
  const reset = await beginReset(r, workday, async () => ({ resources: [] }), signal)
  for (let i = 0; i < 2; i++) {
    const result = await reset.dispatch(
      'Put_Job_Family',
      { Job_Family_Reference: { type: 'WID', id: 'group' } },
      signal,
      trace,
      {},
    )
    assert(result.uncertain)
  }
  assert.equal(trace.length, 1)
  assert.equal(trace[0].status, 'unverified')
  await assert.rejects(reset.restore({ signal }), /unverified/)
})

test('an operation without a schema inverse needs its own checkpoint and one reviewed request', async () => {
  const operation = search().find((n) => n.startsWith('Put_') && !resetPlan(n))
  const r = { ...request, steps: [], reset: {}, frame: 2 }
  let writes = 0
  const workday = async (name, options, signal, trace, hooks) => {
    assert.equal(hooks.review, true)
    writes++
    return { saved: true }
  }
  const reset = await beginReset(r, workday, async () => ({ resources: [] }), signal, {
    observe: async () => Buffer.from('original'),
  })
  const send = () => reset.dispatch(operation, {}, signal, [], {})
  assert((await send()).error)
  await reset.capture({ before: 'old', restore: 'return to old', operation })
  assert((await send()).saved)
  assert((await send()).error)
  assert.equal(writes, 1)
  assert.equal(reset.consumeCheckpoint(), false)
  await reset.capture({ before: 'B', restore: 'Restore B' })
  assert.equal(reset.consumeCheckpoint(), true)
  assert.equal(reset.consumeCheckpoint(), false)
  const prompts = []
  await reset.restore({
    signal,
    approve: async (p) => prompts.push(p),
    remove: async (_, check, screens) => {
      assert.equal(screens[0].image.toString(), 'original')
      assert(await check())
    },
  })
  assert.equal(prompts.length, 2)
  assert.equal(r.reset.status, 'reviewed')
})

test('archived grading reads only the matching baseline and never dispatches a recorded write', async () => {
  const plan = resetPlan('Put_Job_Family')
  const read = async (name) => {
    assert.equal(name, plan.read)
    return page(item('job', 'Original'))
  }
  const before = await snapshot(plan, read, signal)
  const body = { [plan.ref]: { type: 'WID', id: 'job' }, [plan.data]: { Name: 'Updated' } }
  const data = {
    resources: [plan.read],
    fingerprint: digest([[plan.read, before.fingerprint]]),
    edits: [{ operation: plan.write, body, wid: 'job' }],
  }
  const replay = await replayEvidence(data, read, signal)
  assert.equal(replay.baseline()[plan.read].records[0].data.Name, 'Original')
  assert.equal((await replay.changes(signal))[plan.read].changed[0].after.data.Name, 'Updated')
  await assert.rejects(replayEvidence({ ...data, fingerprint: 'wrong' }, read, signal), /changed/)
  data.edits[0].wid = 'different'
  await assert.rejects(replayEvidence(data, read, signal), /manual review/)
})
