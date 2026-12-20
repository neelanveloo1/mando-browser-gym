import { setTenant } from '../browser.mjs'
setTenant('example_dpt1')
import test from 'node:test'
import assert from 'node:assert/strict'
import { loginPage, signIn } from '../session.mjs'
import { capture, tenant, login, openGateway } from '../browser.mjs'

const url = 'https://wd2-impl-identity.workday.com/wday/authgwy/' + tenant + '/upc/login'
const home = 'https://wd2-impl.workday.com/' + tenant + '/d/home.htmld'
const fixture = { user: 'example', password: 'test fixture' }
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
    evaluate: async () => true,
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
    await assert.rejects(signIn(page, fixture), /before sign-in/)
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

test('cross-origin login form stops before either field is filled', async () => {
  const page = fakePage()
  const locator = page.locator
  page.locator = (name) => ({ ...locator(name), evaluate: async () => false })
  await assert.rejects(signIn(page, fixture), /form destination/)
  assert.deepEqual(page.events, [])
})

test('a changed destination after autofill prevents the submit click', async () => {
  const page = fakePage()
  const role = page.getByRole
  page.getByRole = (...args) => ({ ...role(...args), evaluate: async () => !page.events.length })
  await assert.rejects(signIn(page, fixture), /form destination/)
  assert(!page.events.includes('Sign In'))
})
