import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkCredits, funded, slice } from '../host/credits.mjs'

const now = Date.now()
const ledger = {
  title: 'Included Allocation (USD)',
  currency: 'USD',
  remaining: 0.04,
  total: 20,
  periodStart: new Date(now - 1000).toISOString(),
  periodEnd: new Date(now + 7200000).toISOString(),
}
test('the credit check reserves running and recently launched browsers at full CPU', () => {
  const allows = (patch, n = 1) => funded({ creditLedgers: [{ ...ledger, ...patch }] }, now, n)
  const lastInterval = { creditLedgers: [{ ...ledger, periodEnd: new Date(now + slice + 60000).toISOString() }] }
  assert(funded(lastInterval, now, 1, slice, now + 60000))
  assert(!funded(lastInterval, now, 1, slice, now + 60001))
  assert(allows({}, 2))
  assert(!allows({}, 3))
  for (const remaining of [0, -1, 0.019]) assert(!allows({ remaining }))
  assert(!allows({ periodEnd: new Date(now + slice - 100).toISOString() }))
  for (const p of [
    { title: 'Purchased credits' },
    { currency: 'EUR' },
    { remaining: 30 },
    { remaining: null },
    { remaining: '40' },
    { periodEnd: new Date(now).toISOString() },
  ])
    assert.throws(() => allows(p))
  for (const n of [0, NaN, -1, 1.5]) assert.throws(() => allows({}, n))
})

test('only the Vercel billing endpoint gets the cloud credential, and errors fail closed', async (t) => {
  t.mock.property(process, 'env', { ...process.env, GYM_CREDIT_READER: 'fixture', GYM_TEAM_ID: 'team_fixture' })
  let status = 200
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url.origin, 'https://api.vercel.com')
    assert.equal(url.searchParams.get('teamId'), 'team_fixture')
    assert.equal(opts.headers.Authorization, 'Bearer fixture')
    assert.equal(opts.redirect, 'error')
    return Response.json({ creditLedgers: [ledger] }, { status })
  })
  assert.equal(await checkCredits(1), true)
  status = 403
  await assert.rejects(checkCredits(1), /lookup failed/)
  delete process.env.GYM_CREDIT_READER
  await assert.rejects(checkCredits(1), /unavailable/)
})
