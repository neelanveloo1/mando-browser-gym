import { test } from 'node:test'
import assert from 'node:assert/strict'
import { snapshot, beginReset } from '../reset.mjs'
import { sameTask, snapshot as archive } from '../public/runs.js'

const signal = new AbortController().signal
const item = (WID, Name) => ({ ids: { WID }, data: { Name } })
const page = (...records) => ({ records, total: records.length, pages: 1 })
const original = item('calendar', 'Original')
original.data.Day_Breaker_Reference = { name: 'Midnight', ids: { WID: 'time' } }
const group = item('group', 'Existing group')
const request = { task: 'Change a schedule', tenant: 'test', model: 'claude' }

async function fixture() {
  const r = { ...request, reset: { scope: 'schedules' }, steps: [] }
  const calls = [],
    approvals = [],
    calendars = [structuredClone(original)]
  let onSave = () => {}
  const confirm = async ({ op }) => calls.push(op)
  const workday = async (operation, options, _, trace, hooks) => {
    if (operation === 'Get_Work_Schedule_Calendars') return page(...structuredClone(calendars))
    if (operation === 'Get_Work_Schedule_Calendar_Groups') return page(group)
    assert.equal(operation, 'Put_Work_Schedule_Calendar')
    await hooks.authorize({ review: false })
    calls.push(options.body)
    const ref = options.body.Work_Schedule_Calendar_Reference
    if (ref) {
      assert.deepEqual(ref, { type: 'WID', id: 'calendar' })
      assert.deepEqual(options.body.Work_Schedule_Calendar_Data.Day_Breaker_Reference, { type: 'WID', id: 'time' })
      onSave()
    } else calendars[0].data.Name = 'Later'
    return { saved: true, response: { Work_Schedule_Calendar_Reference: { ids: original.ids } } }
  }
  const { dispatch, restore } = await beginReset(r, workday, confirm, signal)
  return {
    r,
    calls,
    approvals,
    calendars,
    dispatch,
    change: () => dispatch('Put_Work_Schedule_Calendar', { body: {} }, signal, [], { authorize: async () => {} }),
    restore: (opts = {}) =>
      restore({ signal, approve: async (action) => approvals.push(action), record: () => {}, ...opts }),
    onSave: (fn) => {
      onSave = fn
    },
  }
}

test('snapshot uses every page, stable ordering and strict IDs, record counts and access', async () => {
  const get = (fn) => snapshot('training', fn, signal)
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
      /Cannot verify/,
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
  assert(!sameTask(f.r, request))
  assert(!sameTask(f.r, { ...request, reset: { scope: 'schedules', fingerprint: 'other' } }))
  assert(sameTask(f.r, archive(f.r)))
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
    const denied = await f.dispatch('Put_Training_Type', {}, signal, [], {})
    assert.match(denied.error, /outside/)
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
    if (kind !== 'unknown') f.r.steps.push({ type: 'type', action: 'Type “Day shift”' })
    const result = f.restore({
      remove: async (targets, check) => {
        assert.match(f.approvals[0], /metered/)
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
