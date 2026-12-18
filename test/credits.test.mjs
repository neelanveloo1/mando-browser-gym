import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import { allowance, signedUpdate } from '../host/credits.mjs'

test('only fresh included credits with room for a full hour of sessions allow new launches', () => {
  const now = Date.now()
  const current = {
    title: 'Included Allocation (USD)',
    currency: 'USD',
    remaining: 1.6,
    total: 20,
    periodStart: new Date(now - 1000).toISOString(),
    periodEnd: new Date(now + 7200000).toISOString(),
  }
  const check = (fields) => allowance({ creditLedgers: [{ ...current, ...fields }] }, now)
  for (const row of [
    { title: 'Purchased credits' },
    { currency: 'GBP' },
    { periodEnd: new Date(now).toISOString() },
    { periodStart: new Date(now + 1).toISOString() },
    { remaining: 21 },
    { remaining: null },
    { remaining: '10' },
    { total: null },
  ])
    assert.throws(() => check(row))
  assert.deepEqual(check({}), { checked: now, allowed: true })
  assert.equal(check({ periodEnd: new Date(now + 60000).toISOString() }).allowed, false)
  for (const remaining of [-1, 0, 1.59]) assert.equal(check({ remaining }).allowed, false)
})

test('the credit reporter signs only a freshness timestamp and a yes/no decision', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const grant = { checked: 1, allowed: true }
  const req = signedUpdate({ ...grant, remaining: 5, team: 'test' }, privateKey)
  assert.equal(req.redirect, 'error')
  assert.deepEqual(JSON.parse(req.body), grant)
  assert(
    verify(
      'sha256',
      Buffer.from(req.body),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(req.headers['X-Gym-Signature'], 'base64'),
    ),
  )
})
