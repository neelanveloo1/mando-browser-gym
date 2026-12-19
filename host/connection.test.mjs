import connection, { ticket } from './api/connection.mjs'
import { Sandbox } from '@vercel/sandbox'
import test from 'node:test'
import assert from 'node:assert/strict'
import { providerKey } from '../session.mjs'
import { createCipheriv, randomBytes } from 'node:crypto'

const tenant = 'example_dpt1'
const fixture = { user: 'example' }
test('sealed provider keys require the matching authenticated tenant, account and model on every use', async (t) => {
  const secret = randomBytes(32).toString('base64url')
  const account = { tenant, user: fixture.user }
  const key = 'fixture-key-only'
  function seal(expires) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'base64url'), iv)
    cipher.setAAD(Buffer.from(JSON.stringify([tenant, fixture.user, 'openai'])))
    const body = cipher.update(JSON.stringify({ key, expires }))
    return 'gym1.' + Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]).toString('base64url')
  }
  const hash = 'a'.repeat(64)
  process.env.GYM_BROKER = randomBytes(32).toString('hex')
  process.env.GYM_CONNECTION_WRAP = secret
  const issuer = { hash, url: 'https://launcher.invalid/api/connection', ticket: ticket(hash, process.env.GYM_BROKER) }
  let running = { tags: { gym: hash }, status: 'running' }
  t.mock.method(Sandbox, 'get', async () => running)
  const send = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, issuer.url)
    assert.equal(options.redirect, 'error')
    const body = JSON.parse(options.body)
    assert(!('password' in body))
    return connection(
      { method: 'POST', headers: { authorization: options.headers.Authorization }, body },
      {
        setHeader(_, cache) {
          assert.match(cache, /no-store/)
        },
        json: (data) => Response.json(data),
        status: (status) => ({ end: () => new Response(null, { status }) }),
      },
    )
  })
  const token = seal(Date.now() + 60000)
  assert.equal(await providerKey(token, 'openai', { ...account, password: 'never forwarded' }, issuer), key)
  assert.equal(await providerKey(key, 'openai'), key)
  assert.equal(send.mock.callCount(), 1)
  for (const args of [
    [token, 'openai', undefined, issuer],
    [token, 'openai', { ...account, tenant: 'other' }, issuer],
    [token, 'openai', { ...account, user: 'other' }, issuer],
    [token, 'claude', account, issuer],
    [token, 'openai', account],
    [token, 'openai', account, { ...issuer, hash: 'c'.repeat(64) }],
    [token + 'xx', 'openai', account, issuer],
    [seal(Date.now() - 1), 'openai', account, issuer],
  ])
    await assert.rejects(providerKey(...args), /Cannot open this connection/)
  running.status = 'stopped'
  await assert.rejects(providerKey(token, 'openai', account, issuer))
  running = { tags: { gym: 'other' }, status: 'running' }
  await assert.rejects(providerKey(token, 'openai', account, issuer))
})
