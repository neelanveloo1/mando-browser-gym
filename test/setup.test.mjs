import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTenant, setTenant, login, inTenant } from '../browser.mjs'
import { loginPage } from '../session.mjs'

test('public install starts blank and builds only Workday GMS URLs', () => {
  assert(!inTenant('https://impl.workday.com//d/home.htmld'))
  const id = 'example_dpt2'
  const url = 'https://impl.workday.com/wday/authgwy/' + id + '/login.htmld?returnTo=https://other.invalid/'
  setTenant(url)
  assert.equal(login, 'https://impl.workday.com/wday/authgwy/' + id + '/login.htmld?returnTo=/' + id + '/d/home.htmld')
  assert(loginPage('https://wd12-impl-identity.workday.com/wday/authgwy/' + id + '/upc/login'))
  assert(inTenant('https://wd12-impl.workday.com/' + id + '/d/home.htmld'))
  for (const val of [
    null,
    {},
    '',
    '../other',
    'example%2fother',
    'a?b',
    'a/b',
    'a#b',
    url.replace('https:', 'http:'),
    url.replace('.com/', '.com.example/'),
    url.replace('impl.', 'user@impl.'),
    url.replace('impl.', 'prod.'),
    url.replace('.com/', '.com:1234/'),
  ])
    assert.throws(() => parseTenant(val))
  setTenant('another_dpt')
  assert(!inTenant('https://wd12-impl.workday.com/' + id + '/d/home.htmld'))
  assert(!loginPage('https://wd12-impl-identity.workday.com/wday/authgwy/' + id + '/upc/login'))
})
