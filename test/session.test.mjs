import { setTenant } from '../browser.mjs'
setTenant('example_dpt1')
import test from 'node:test'
import assert from 'node:assert/strict'
import { loginPage, providerKey, signIn } from '../session.mjs'
import { createCipheriv, randomBytes } from 'node:crypto'
import { capture, tenant, login, openGateway } from '../browser.mjs'

const url = 'https://wd2-impl-identity.workday.com/wday/authgwy/' + tenant + '/upc/login'
const home = 'https://wd2-impl.workday.com/' + tenant + '/d/home.htmld'
const fixture = { user: 'example', password: 'test fixture' }
test('sealed provider keys require the matching authenticated tenant, account and model on every use', () => {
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
  const token = seal(Date.now() + 60000)
  assert.equal(providerKey(token, 'openai', account, secret), key)
  assert.equal(providerKey(key, 'openai'), key)
  for (const args of [
    [token, 'openai', undefined, secret],
    [token, 'openai', { ...account, tenant: 'other' }, secret],
    [token, 'openai', { ...account, user: 'other' }, secret],
    [token, 'claude', account, secret],
    [token, 'openai', account],
    [token + 'xx', 'openai', account, secret],
    [seal(Date.now() - 1), 'openai', account, secret],
  ])
    assert.throws(() => providerKey(...args), /Cannot open this connection/)
})
test('gateway timeouts with a successful HTTP status stop before authentication', async () => {
  let requests = 0
  const page = {
    url: () => login,
    goto: async () => {
      requests++
      return { status: () => 200 }
    },
    getByText: (re) => ({ count: async () => Number(re.test('Request timed out.')) }),
  }
  await assert.rejects(openGateway(page), /No password submitted/)
  assert.equal(requests, 2)
})
test('a successful gateway redirect outside the tenant stops before filling either field', async () => {
  for (const target of ['https://example.invalid/', url.replace(tenant, 'other')]) {
    const page = fakePage()
    page.url = () => target
    page.goto = async () => ({ status: () => 200 })
    await assert.rejects(signIn(page, fixture), /redirected outside the selected tenant/)
    assert.deepEqual(page.events, [])
  }
})
test('credentials are scoped to the GMS identity page', () => {
  assert(loginPage(url + '?returnTo=/'))
  for (const bad of [
    home,
    '',
    url + '2',
    url.replace(tenant, 'other'),
    url.replace('.com/', '.com.invalid/'),
    url.replace('https', 'http'),
    url.replace('://', '://other@'),
  ])
    assert(!loginPage(bad))
})

function fakePage(next = home) {
  const events = []
  let current = url
  const field = (name) => ({
    waitFor: async () => {},
    count: async () => (name === 'Close' ? 0 : 1),
    or() {
      return this
    },
    fill: async () => {
      events.push(name)
    },
    click: async () => {
      events.push(name)
      current = next
    },
  })
  return {
    events,
    url: () => current,
    frames: () => [],
    isClosed: () => false,
    evaluate: () => true,
    getByLabel: field,
    locator: field,
    getByRole: (_, { name }) => field(name),
    getByText: () => ({ count: () => 1 }),
  }
}
test('closed window can be replaced, signed-in pages do not resubmit, and capture excludes login', async () => {
  for (let i = 0; i < 2; i++) {
    const page = fakePage()
    await assert.rejects(capture(page, false), /Login pages/)
    assert.equal(await signIn(page, fixture), new URL(url).hostname)
    await signIn(page, fixture)
    assert.deepEqual(page.events, ['Username', 'input[type=password]', 'Sign In'])
  }
  await assert.rejects(signIn(fakePage()), /sign-in details/)
})
test('rejection never loops or retains a rejected login', async () => {
  const page = fakePage(url)
  await assert.rejects(signIn(page, fixture), /not repeated/)
  await assert.rejects(signIn(fakePage()), /sign-in details/)
  assert.equal(page.events.filter((x) => x === 'Sign In').length, 1)
})
test('a redirect between fields prevents credential submission', async () => {
  const page = fakePage()
  page.getByLabel = () => ({
    or() {
      return this
    },
    count: () => 1,
    fill: async () => {
      page.url = () => url.replace(tenant, 'other')
    },
  })
  await assert.rejects(signIn(page, fixture))
  assert.deepEqual(page.events, [])
  await assert.rejects(signIn(fakePage()), /sign-in details/)
})
