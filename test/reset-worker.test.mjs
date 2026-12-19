import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { beginReset } from '../reset.mjs'
import { resetPlan } from '../workday-schema.mjs'
import worker from '../site/worker/index.js'
import { DB } from '../site/scripts/database.mjs'

const hash = (x) => createHash('sha256').update(x).digest('hex')
const pin = {
  scope: hash('scope'),
  series: hash('series'),
  task: hash('task'),
  resource: 'Service.Get_Records',
  fingerprint: hash('start'),
}
function session(label) {
  const key = hash('key' + label)
  DB.prepare('INSERT INTO browser_session(hash,runner,started,expires) VALUES(?,?,?,?)')
    .bind(hash(label), hash('Bearer ' + key), Date.now(), Date.now() + 60000)
    .run()
  return async (op, extra = {}, body = false) => {
    const req = new Request('https://example.test/checkpoint', {
      method: 'POST',
      headers: { 'X-Gym-Runner': key },
      body: JSON.stringify({ op, tenant: hash('tenant'), attempt: hash(label), exclusive: true, ...extra }),
    })
    const res = await worker.fetch(req, { DB })
    if (body) {
      const response = await res.json()
      if (!res.ok) throw Error(response.error)
      return response
    }
    return op === 'list' ? res.json() : res.status
  }
}

test('a crash leaves a quarantined tenant until the current owner independently compares all pins', async () => {
  const first = session('first'),
    next = session('next')
  assert.equal(await first('acquire'), 200)
  assert.equal(await first('compare', pin), 200)
  DB.prepare('UPDATE browser_session SET expires=0 WHERE hash=?').bind(hash('first')).run()
  assert.equal(await next('acquire', { exclusive: false }), 409)
  assert.equal(await next('acquire'), 200)
  assert.equal((await next('list', { task: hash('another task') })).unresolved, true)
  assert.equal(await first('verified', pin), 403)
  assert.equal(await next('verified', pin), 409)
  assert.equal(await next('compare', { ...pin, fingerprint: hash('drift') }), 409)
  assert.equal(await next('compare', pin), 200)
  const second = { ...pin, scope: hash('other'), series: hash('other series'), resource: 'Service.Get_Other' }
  assert.equal(await next('compare', second), 200)
  assert.equal(await next('verifiedAll', { pins: [pin] }), 409)
  assert.equal(await next('verifiedAll', { pins: [pin, second] }), 200)
  assert.equal((await next('list', { task: pin.task })).unresolved, false)
  assert.equal(await next('release'), 200)
  assert.equal(await next('acquire', { exclusive: false }), 200)
})

test('another tenant cannot claim or delete a baseline with the same digests', async () => {
  const a = session('tenant a'),
    b = session('tenant b')
  const tenant = hash('tenant a')
  const other = hash('tenant b')
  const own = { ...pin, tenant, series: hash('a series'), scope: hash('a scope') }
  assert.equal(await a('acquire', { tenant }), 200)
  assert.equal(await a('compare', own), 200)
  assert.equal(await b('acquire', { tenant: other }), 200)
  assert.equal(await b('compare', { ...own, tenant: other }), 409)
  assert.equal(await b('verified', { ...own, tenant: other }), 409)
  assert.equal(await a('release', { tenant: other }), 200)
  assert.equal(await a('verified', own), 200)
})

test('coordinator and reset together reconcile a lost runner on a different task without replaying its writes', async () => {
  const signal = new AbortController().signal
  const plan = resetPlan('Put_Job_Family')
  const row = { ids: { WID: 'job' }, data: { Name: 'Original' } }
  let submissions = 0
  const api = async (name, { body }, s, trace, hooks) => {
    if (name === plan.read) return { records: [row], total: 1, pages: 1 }
    await hooks.authorize({ review: false })
    submissions++
    row.data.Name = body[plan.data].Name
    return { saved: true, response: { [plan.ref]: { ids: row.ids } } }
  }
  const tenant = hash('interrupted')
  const guard = (label) => {
    const send = session(label)
    return ({ op, ...extra }) => send(op, { tenant, ...extra }, true)
  }
  const old = guard('crashed')
  await old({ op: 'acquire' })
  const run = (task) => ({ task, tenant: 'interrupted', reset: {}, steps: [] })
  const c = await beginReset(run('Rename'), api, old, signal)
  const result = await c.dispatch(
    plan.write,
    { body: { [plan.ref]: { type: 'WID', id: 'job' }, [plan.data]: { Name: 'Temporary' } } },
    signal,
    [],
    { authorize: async () => true },
  )
  assert(result.saved)
  DB.prepare('DELETE FROM browser_session WHERE hash=?').bind(hash('crashed')).run()

  const next = guard('recovery')
  await assert.rejects(next({ op: 'acquire', exclusive: false }), /restoration/)
  await next({ op: 'acquire' })
  const options = { approve: async () => true }
  await assert.rejects(beginReset(run('New task'), api, next, signal, options), /verify the starting state/)
  row.data.Name = 'Original' // independent manual repair
  const recovered = run('New task')
  const retry = await beginReset(recovered, api, next, signal, options)
  await retry.restore({ signal })
  assert.equal(recovered.reset.integrity.status, 'verified')
  assert.equal(recovered.reset.integrity.recovery, 'manual')
  assert.equal(submissions, 1)
  await next({ op: 'release' })
  await next({ op: 'acquire', exclusive: false })
})
