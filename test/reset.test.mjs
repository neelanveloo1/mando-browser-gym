import { describe, resetPlan, resolve, search } from '../workday-schema.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { snapshot, beginReset, digest, recordChanges } from '../reset.mjs'
import { matchesEdit } from '../records.mjs'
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
  assert.deepEqual(archive(f.r).diff[0].rows[0].fields, [{ path: ['Name'], before: 'Original', after: 'Later' }])
  assert(!sameTask(f.r, request))
  assert(sameTask(f.r, { ...request, reset: { scope: 'auto', fingerprint: 'other' } }))
  assert(sameTask(f.r, archive(f.r)))
})

// Discover cases from the checked-in Workday schema, independently of any recorded task.
function* pairs() {
  for (const name of search().filter((n) => n.startsWith('Put_'))) {
    for (const service of resolve(name).choices) {
      const plan = resetPlan(service + '.' + name)
      if (plan) {
        assert.equal(plan.write, service + '.' + name)
        yield plan
      }
    }
  }
}

test('effective dates are checked before dispatch across Workday services', async (t) => {
  const services = new Set()
  let count = 0
  for (const plan of pairs()) {
    const field = describe(plan.write, plan.data).request.Effective_Date
    const dated = field === 'date' || field === 'date?'
    assert.equal(plan.effectiveDated, dated, plan.write)
    if (!dated) continue
    count++
    services.add(resolve(plan.write).service)
    for (const known of [true, false]) {
      const r = { ...request, task: 'Update the record', reset: {}, steps: [] }
      const row = { ids: { WID: 'id' }, data: known ? { Effective_Date: '2026-01-01' } : { ID: 'original' } }
      let submitted = false
      const read = async (op) => {
        if (op === plan.write) {
          submitted = true
          return { error: 'Test stopped before saving' }
        }
        assert.equal(op, plan.read)
        return page(row)
      }
      const session = await beginReset(r, read, async () => ({ resources: [] }), signal)
      const body = { [plan.ref]: { type: 'WID', id: 'id' }, [plan.data]: { Effective_Date: '2026-02-01' } }
      const result = await session.dispatch(plan.write, { body }, signal, [], {})
      assert.match(result.error, known ? /No write sent.*2026-01-01/ : /No write sent.*did not return/, plan.write)
      assert.deepEqual(r.reset.journal, [])
      assert(!submitted)
      if (known) {
        body[plan.data].Effective_Date = row.data.Effective_Date
        await session.dispatch(plan.write, { body }, signal, [], {})
        assert(submitted, plan.write)
      }
    }
  }
  assert(services.size > 1)
  t.diagnostic(count + ' effective-dated operations across ' + services.size + ' services')
})

test('partial updates can preserve nested fields but cannot claim unrelated changes', (t) => {
  const services = new Set()
  let count = 0
  for (const plan of pairs()) {
    const data = describe(plan.write, plan.data).request
    for (const [key, def] of Object.entries(data)) {
      if (!def.fields || def.type.includes('[]')) continue
      const [edit, other] = Object.keys(def.fields).filter((k) => /^boolean\??$/.test(def.fields[k]))
      if (!other) continue
      count++
      services.add(resolve(plan.write).service)
      const row = (fields) => ({ ids: { WID: 'id' }, data: { [key]: fields } })
      const prior = row({ [edit]: false, [other]: false })
      const patch = { [key]: { [edit]: true } }
      const matches = (fields) => matchesEdit(plan, prior, patch, row(fields))
      assert(matches({ [edit]: true, [other]: false }), plan.write)
      assert(matches({ [edit]: true }), plan.write)
      assert(!matches({ [edit]: true, [other]: true }), plan.write)
      assert(!matches({ [edit]: false, [other]: false }), plan.write)
    }
  }
  assert(services.size > 1)
  t.diagnostic(count + ' nested structures across ' + services.size + ' services')
})

test('replay differences preserve missing, falsy and nested values, and exclude unchanged fields', () => {
  const collection = (data) => ({ rows: new Map(Object.entries(data).map(([id, data]) => [id, { id, data }])) })
  const a = collection({ a: { keep: 'private', flags: [false], old: null }, b: { Name: 'removed' } })
  const b = collection({ a: { keep: 'private', flags: [true], added: 0 }, c: { Name: 'created' } })
  const r = {}
  recordChanges(r, 'Service.Get_Test', a, b, true)
  const [{ rows, late }] = JSON.parse(JSON.stringify(r.diff))
  assert(late)
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['Edited', 'Removed', 'Created'],
  )
  assert.deepEqual(rows[0].fields, [
    { path: ['flags', '0'], before: false, after: true },
    { path: ['old'], before: null },
    { path: ['added'], after: 0 },
  ])
  assert.deepEqual(rows[1].fields, [{ path: ['Name'], before: 'removed' }])
  assert.deepEqual(rows[2].fields, [{ path: ['Name'], after: 'created' }])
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
  for (const plan of pairs()) {
    assert.equal(resetPlan(plan.read), plan)
    const service = resolve(plan.write).service
    assert.equal(resolve(plan.read).service, service)
    services.add(service)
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

test('a baseline is detached from API data and rejects incomplete identities and redactions', async () => {
  const row = item('unique', 'Initial')
  const read = (payload) => snapshot(resetPlan('Put_Training_Type'), async () => payload, signal)
  const start = await read(page(row))
  row.data.Name = 'Changed outside'
  assert.equal(start.rows.get('unique').data.Name, 'Initial')
  for (const result of [
    page(item('   ', 'Missing')),
    page(item('undefined', 'Missing')),
    { ...page(row), redacted: true },
    { ...page(row), page: 2 },
    page({ ...row, data: { Name: undefined } }),
    page({ ...row, data: { Related: { ids: {} } } }),
  ])
    await assert.rejects(read(result), /complete records/)
})

test('declared resources are pinned before billing and browser recovery waits for every baseline', async () => {
  const resource = resetPlan('Put_Job_Family').read
  const r = { ...request, reset: {}, steps: [] }
  const read = async () => page(group)
  await beginReset(r, read, async () => ({ resources: [] }), signal, { resources: [resource] })
  assert.deepEqual(r.reset.resources, [resource])
  const ops = []
  const checkpoint = async ({ op, resource: name }) => {
    ops.push(op)
    if (op === 'list') return { resources: ['browser', resource] }
    if (op === 'compare' && name === resource) throw Error('mismatch')
  }
  await assert.rejects(beginReset({ ...request, reset: {} }, read, checkpoint, signal, { approve: async () => true }))
  assert(!ops.includes('verified'))
})

test('a changing collection during baseline acquisition blocks dispatch', async () => {
  let count = 0
  await assert.rejects(
    beginReset(
      { ...request, reset: {} },
      async () => page(item('w', String(count++))),
      async () => ({ resources: [resetPlan('Put_Job_Family').read] }),
      signal,
    ),
    /changed/,
  )
})

test('unrelated drift in a watched set blocks a write before submission', async () => {
  const f = await fixture()
  f.calendars.push(item('external', 'Someone else'))
  await assert.rejects(f.change(), /changed/)
  assert.deepEqual(f.calls, ['compare'])
})

test('a reviewer decline cannot become permission and irreversible requests cannot use manual cleanup', async () => {
  const r = { ...request, steps: [], reset: {} }
  const workday = async (name, options, s, trace, hooks) => {
    if (name.includes('Get_')) return page(group)
    if ((await hooks.authorize({ review: true })) === false) return { error: 'declined' }
    assert.fail('dispatched after decline')
  }
  const c = await beginReset(r, workday, async () => ({ resources: [] }), signal, { observe: async () => '' })
  const answer = await c.dispatch(
    'Put_Job_Family',
    {
      Job_Family_Reference: { type: 'WID', id: 'group' },
      Job_Family_Data: { Name: 'New' },
    },
    signal,
    [],
    { authorize: async () => false },
  )
  assert.equal(answer.error, 'declined')
  const refused = await c.capture({ operation: 'Hire_Employee', before: 'old', restore: 'undo' })
  assert.match(refused.error, /irreversible/)
})

test('restoration shares one result, journals both operations and seals dispatch', async () => {
  const f = await fixture()
  await f.change()
  f.onSave(() => {
    f.calendars[0] = original
  })
  await Promise.all([f.restore(), f.restore()])
  await f.restore()
  assert.equal(f.r.diff.length, 1)
  assert.deepEqual(
    f.calls.filter((x) => typeof x === 'string'),
    ['compare', 'verified'],
  )
  const { integrity, journal } = f.r.reset
  assert.equal(integrity.before, integrity.after)
  assert.equal(integrity.status, 'verified')
  assert.deepEqual(
    journal.map((x) => [x.phase, x.status]),
    [
      ['forward', 'verified'],
      ['restore', 'verified'],
    ],
  )
  assert(!JSON.stringify(journal).includes('Midnight'))
  await assert.rejects(f.change(), /closed/)
})

test('a failed inverse is journaled, quarantined and never automatically resubmitted', async () => {
  const f = await fixture()
  await f.change()
  await assert.rejects(f.restore(), /differs/)
  await assert.rejects(f.restore(), /differs/)
  assert.equal(f.calls.length, 3)
  assert.equal(f.r.reset.integrity.status, 'quarantined')
  assert.equal(f.r.reset.journal.at(-1).status, 'unverified')
})

test('lost ownership fences the next action even when the process still runs', async () => {
  const f = { ...request, steps: [], reset: {} }
  const checkpoint = async ({ op }) => {
    if (op === 'list') return { resources: [], protected: true }
    if (op === 'fence') throw Error('lease lost')
  }
  const c = await beginReset(f, async () => page(group), checkpoint, signal)
  await assert.rejects(c.markBrowser(), /reservation/i)
})

test('rollback restores referenced originals first, removes dependants first and rejects cycles', async () => {
  const { rollbackOrder } = await import('../restoration.ts')
  const row = (id, ref) => ({ id, data: ref ? { nested: [{ ids: { WID: ref } }] } : {} })
  const a = row('a'),
    b = row('b', 'a'),
    c = row('c', 'b')
  const edits = [a, b, c].map((original, index) => ({ original, row: original, index }))
  assert.deepEqual(rollbackOrder(edits, 'edit'), edits)
  const created = [c, b, a].map((row, index) => ({ row, index }))
  assert.deepEqual(rollbackOrder(created, 'remove'), created)
  a.data = { ref: { ids: { WID: 'c' } } }
  assert.throws(() => rollbackOrder(edits, 'edit'), /cycle/)
})

test('reverting a confirmed edit behind the runner is external drift even if it exactly matches baseline', async () => {
  const f = await fixture()
  await f.change()
  f.calendars[0] = structuredClone(original)
  await assert.rejects(f.restore(), /changed/)
  assert.equal(f.r.reset.integrity.status, 'quarantined')
  assert(!f.calls.includes('verified'))
})

test('a reviewed write awaiting permission at shutdown never dispatches afterward', async () => {
  const start = Promise.withResolvers(),
    release = Promise.withResolvers()
  const row = item('job', 'Original')
  let submissions = 0
  const api = async (name, _, s, trace, hooks) => {
    if (name.includes('Get_')) return page(row)
    if ((await hooks.authorize({})) === false) return { error: 'denied' }
    submissions++
    return { saved: true }
  }
  const c = await beginReset({ ...request, reset: {}, steps: [] }, api, async () => ({ resources: [] }), signal)
  const pending = c.dispatch(
    'Put_Job_Family',
    {
      Job_Family_Reference: { type: 'WID', id: 'job' },
      Job_Family_Data: { Name: 'new' },
    },
    signal,
    [],
    {
      authorize: () => {
        start.resolve()
        return release.promise
      },
    },
  )
  await start.promise
  await assert.rejects(c.restore({ signal }), /unverified/)
  release.resolve(true)
  await pending.catch(() => {})
  assert.equal(submissions, 0)
})

test('preflight independently reopens earlier records after capturing every requested resource', async () => {
  const first = resetPlan('Put_Job_Family').read
  const second = resetPlan('Put_Compensation_Grade').read
  let drift = false
  const read = async (name) => {
    if (name === second) drift = true
    return page(item(name, name === first && drift ? 'Drift' : 'Original'))
  }
  await assert.rejects(
    beginReset({ ...request, reset: {} }, read, async () => ({ resources: [first, second] }), signal),
    /changed/,
  )
})

test('an interrupted comparison cannot automatically dismiss possible delayed side effects', async () => {
  const service = async () => ({ resources: [resetPlan('Put_Job_Family').read], unresolved: true, protected: true })
  const read = async () => page(group)
  await assert.rejects(
    beginReset({ ...request, reset: {} }, read, service, signal, { approve: async () => false }),
    /Review required/,
  )
})

test('snapshots refuse stale, partial or noncanonical collection shapes', async () => {
  const sparse = Object.assign(Array(1), { extra: 'hole' })
  for (const data of [{ ...page(group), stale: true }, { ...page(group), complete: false }, page(item('a', sparse))]) {
    await assert.rejects(
      snapshot(resetPlan('Put_Job_Family'), async () => data, signal),
      /complete records/,
    )
  }
})

test('add-only writes require a scalar flag, never a coerced list', async () => {
  const read = async (name) => {
    assert(name.includes('Get_'), 'ambiguous write dispatched')
    return page(group)
  }
  const c = await beginReset({ ...request, reset: {} }, read, async () => ({ resources: [] }), signal)
  const result = await c.dispatch('Put_Job_Family', { '@Add_Only': [true] }, signal, [], {})
  assert.match(result.error, /Add_Only/)
})

test('a change to an already verified resource during final inspection keeps every dirty pin', async () => {
  const first = resetPlan('Put_Job_Family').read
  const second = resetPlan('Put_Compensation_Grade').read
  const pins = []
  let count = 0
  const read = async (name) => {
    if (name === second) count++
    return page(item(name, name === first && count >= 4 ? 'Drift' : 'Original'))
  }
  const c = await beginReset(
    { ...request, reset: {}, steps: [] },
    read,
    async ({ op }) => (op === 'list' ? { resources: [first, second] } : pins.push(op)),
    signal,
  )
  await assert.rejects(c.restore({ signal }), /differs/)
  assert.deepEqual(pins, ['compare', 'compare'])
})

test('a thrown write with unknown transport outcome cannot be followed by another request', async () => {
  let sends = 0
  const api = async (name, _, signal, calls, hooks) => {
    if (name.includes('Get_')) return page(group)
    await hooks.authorize({})
    sends++
    throw Error('transport interrupted')
  }
  const c = await beginReset({ ...request, reset: {}, steps: [] }, api, async () => ({ resources: [] }), signal)
  const submit = () =>
    c.dispatch('Put_Job_Family', { Job_Family_Reference: { type: 'WID', id: 'group' } }, signal, [], {
      authorize: async () => true,
    })
  await assert.rejects(submit(), /transport interrupted/)
  assert.equal((await submit()).uncertain, true)
  assert.equal(sends, 1)
  await assert.rejects(c.restore({ signal }), /unverified/)
})

test('a closed comparison cannot pin the tenant again via delayed browser input', async () => {
  const calls = []
  const c = await beginReset(
    { ...request, reset: {}, steps: [] },
    async () => page(group),
    async ({ op }) => (op === 'list' ? { resources: [] } : calls.push(op)),
    signal,
  )
  await c.restore({ signal })
  await assert.rejects(c.markBrowser(), /closed/)
  assert.deepEqual(calls, [])
})

test('an interrupted inverse remains unverified even when its change landed', async () => {
  const f = await fixture()
  await f.change()
  f.onSave(() => {
    f.calendars[0] = original
    throw Error('connection ended before response')
  })
  await assert.rejects(f.restore(), /connection ended/)
  assert.equal(f.r.reset.journal.at(-1).status, 'unverified')
  assert.equal(f.r.reset.integrity.status, 'quarantined')
  assert(!f.calls.includes('verified'))
})

test('Workday can use different reference names in a Put request and its receipt, including on rollback', async () => {
  const plan = resetPlan('Put_Job_Family_Group')
  const r = { ...request, reset: {}, steps: [] }
  const record = item('original', 'Original')
  const backend = async (op, options) => {
    if (op === plan.read) return page(structuredClone(record))
    assert.equal(options.body.Job_Family_Group_Reference.id, 'original')
    record.data.Name = options.body.Job_Family_Group_Data.Name
    return { saved: true, response: { Job_Family_Groups_Reference: { ids: { WID: 'original' } } } }
  }
  const reset = await beginReset(r, backend, async () => ({ resources: [plan.read] }), signal)
  const saved = await reset.dispatch(
    plan.write,
    {
      body: { Job_Family_Group_Reference: { type: 'WID', id: 'original' }, Job_Family_Group_Data: { Name: 'Changed' } },
    },
    signal,
    [],
    {},
  )
  assert.equal(saved.saved, true)
  assert.equal(record.data.Name, 'Changed')
  await reset.restore({ signal, record: () => {} })
  assert.equal(record.data.Name, 'Original')
  assert.equal(r.reset.status, 'verified')
})
test('a second Workday receipt reference cannot silently override an ambiguous identity', async () => {
  const plan = resetPlan('Put_Job_Family_Group')
  const r = { ...request, reset: {}, steps: [] }
  const record = item('original', 'Original')
  const backend = async (op) => {
    if (op === plan.read) return page(structuredClone(record))
    record.data.Name = 'Changed'
    return {
      saved: true,
      response: {
        Job_Family_Group_Reference: { ids: { WID: 'original' } },
        Job_Family_Groups_Reference: { ids: { WID: 'another' } },
      },
    }
  }
  const reset = await beginReset(r, backend, async () => ({ resources: [plan.read] }), signal)
  const result = await reset.dispatch(
    plan.write,
    { body: { [plan.ref]: { type: 'WID', id: 'original' }, [plan.data]: { Name: 'Changed' } } },
    signal,
    [],
    {},
  )
  assert.equal(result.uncertain, true)
})

test('report navigation keeps the crash pin and verifies tracked data without a cleanup agent or a reviewer', async () => {
  const r = { ...request, reset: {}, steps: [] }
  const resource = resetPlan('Put_Job_Family').read
  const ops = []
  const c = await beginReset(
    r,
    async () => page(group),
    async (m) => {
      ops.push(m)
      return { resources: [resource], protected: true }
    },
    signal,
  )
  await c.markBrowser({ navigation: true })
  await c.markBrowser({ navigation: true })
  assert.equal(ops.filter((x) => x.op === 'fence').length, 2)
  assert(ops.some((x) => x.op === 'compare' && x.resource === 'browser'))
  await c.restore({ signal })
  assert.equal(r.reset.status, 'verified')
  assert.equal(r.reset.integrity.before, r.reset.integrity.after)
  assert.deepEqual(
    ops.at(-1).pins.map((p) => p.resource),
    [resource, 'browser'],
  )
})
test('later navigation cannot clear an earlier possible edit', async () => {
  const c = await beginReset(
    { ...request, reset: {}, steps: [] },
    async () => page(group),
    async () => ({ resources: [] }),
    signal,
  )
  await c.markBrowser({ navigation: true })
  await c.markBrowser({ navigation: false })
  await c.markBrowser({ navigation: true })
  await assert.rejects(c.restore({ signal }), /Review required/)
})

test('cleanup rechecks ownership after reading a removal target', async () => {
  const { restoreScreens } = await import('../rollback.ts')
  const row = { id: 'item', name: 'Temporary', type: 'Group', data: {} }
  let owned = true,
    reads = 0,
    clicked = false
  const state = {
    read: async () => {
      if (++reads === 2) owned = false
      return { rows: new Map([[row.id, row]]) }
    },
  }
  const fence = async () => {
    if (!owned) throw Error('reservation lost')
  }
  await assert.rejects(
    restoreScreens([{ state, row }], [], [], fence, fence, {
      signal,
      approve: async () => true,
      remove: async (_, check) => {
        if (await check()) clicked = true
      },
    }),
    /reservation lost/,
  )
  assert.equal(reads, 2)
  assert.equal(clicked, false)
})
