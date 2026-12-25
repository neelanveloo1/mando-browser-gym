import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import { chromium } from 'playwright-core'
import { Readable } from 'node:stream'

// Exercise the private VM request handler without opening a port or launching a browser.
test('the runner rejects other sessions and only reports key presence', async (t) => {
  let handle
  t.mock.method(http, 'createServer', (handler) => {
    handle = handler
    return { listen() {} }
  })
  const token = 'Bearer fixture-session'
  process.env.GYM_SESSION_HASH = createHash('sha256').update(token).digest('hex')
  await import('../server.mjs')
  assert.equal(process.env.GYM_SESSION_HASH, undefined)

  async function post(url, data = {}, authorization = token) {
    const req = Object.assign(Readable.from([JSON.stringify(data)]), {
      url,
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
    })
    const res = {
      setHeader() {},
      writeHead(status) {
        this.status = status
        return this
      },
      end(body) {
        if (body) this.data = JSON.parse(body)
      },
    }
    await handle(req, res)
    return res
  }
  const key = 'example-only-not-real',
    model = 'claude'
  assert.equal((await post('/key', { key, model }, 'Bearer other')).status, 403)
  assert.equal((await post('/key', { key, model: 'constructor' })).status, 400)
  assert.equal((await post('/key', { key, model })).status, 200)
  const state = await post('/state')
  assert.deepEqual(state.data.connected, [model])
  assert(!JSON.stringify(state.data).includes(key))
  assert.equal((await post('/state', {}, '')).status, 403)
  assert.equal((await post('/grade')).status, 400)
  assert.equal(state.data.runnerVersion, 13)
  assert.equal((await post('/start/11', { model, task: 'Old tab' })).status, 400)
  const legacy = await post('/start/13', { model, explore: true, task: 'Check settings' })
  assert.match(legacy.data.error, /Refresh/)
  const retired = await post('/start/13', { model, practice: true, task: 'old tab' })
  assert.match(retired.data.error, /Refresh/)
  assert.equal((await post('/start', { model, task: 'Read settings' })).status, 400)
  assert.equal((await post('/key', { model, key: '' })).status, 200)
  assert.deepEqual((await post('/state')).data.connected, [])

  const { runs } = await import('../gym.mjs')
  runs.push({ id: 'trial', steps: [{ action: 'one' }, { action: 'two' }], frame: 2 })
  assert.deepEqual((await post('/state')).data.runs, [])
  assert.equal((await post('/state', { frames: {} })).data.runs[0].steps.length, 2)
  assert.deepEqual((await post('/state', { frames: { trial: 1 } })).data.runs[0].steps, [{ action: 'two' }])
  runs.pop()

  let lateHome = false
  let captures = 0
  const opened = []
  let closed = 0
  t.mock.method(chromium, 'launch', async () => ({
    async newContext() {
      const page = {
        on() {},
        locator: (selector) => selector,
        screenshot: async (options) => {
          assert.deepEqual(options.mask, ['input,textarea'])
          captures++
          return Buffer.from('empty login')
        },
        setDefaultTimeout() {},
        getByText: () => ({ count: async () => 0 }),
        goto(url) {
          opened.push(url)
        },
        isClosed: () => false,
        frames: () => [],
        evaluate: () => true,
        url: () =>
          lateHome
            ? 'https://wd2-impl.workday.com/second/d/home.htmld'
            : opened
                .at(-1)
                .replace('impl.workday.com', 'impl-identity.workday.com')
                .replace(/login.htmld.*/, 'upc/login'),
      }
      return { on() {}, route() {}, newPage: () => page }
    },
    close() {
      closed++
    },
  }))
  let maintenance = true
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, 'https://impl.workday.com')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.headers, undefined)
    return new Response(null, {
      status: 302,
      headers: { location: maintenance ? '/wday/drs/outage' : '/wday/authgwy/first/upc/login' },
    })
  })
  const outage = await post('/connect', { tenant: 'first' })
  assert.match(outage.data.error, /maintenance.*No password submitted/)
  assert.deepEqual(opened, [])
  assert.equal((await post('/state')).data.workday, 'Connect')
  maintenance = false
  assert.equal((await post('/connect', { tenant: 'first' })).status, 200)
  assert.equal(captures, 1)
  const preview = async () => {
    let image
    await handle(
      { method: 'GET', url: '/live.jpg', headers: { authorization: token } },
      {
        setHeader() {},
        writeHead() {
          return this
        },
        end(bytes) {
          image = bytes
        },
      },
    )
    assert.equal(image.toString(), 'empty login')
  }
  await preview()
  await post('/signin', { tenant: 'first', user: 'example', password: 'fixture' })
  await preview()
  assert.equal(captures, 1)
  assert.equal((await post('/connect', { tenant: 'second' })).status, 400)
  assert.equal((await post('/disconnect')).status, 200)
  assert.equal(closed, 1)
  assert.equal((await post('/connect', { tenant: 'second' })).status, 200)
  assert.equal((await post('/state')).data.tenant, 'second')
  const stale = await post('/start/13', { tenant: 'first', task: 'Inspect settings', model })
  assert.match(stale.data.error, /tenant changed/)
  assert.deepEqual(
    opened.map((u) => new URL(u).pathname),
    ['/wday/authgwy/first/login.htmld', '/wday/authgwy/second/login.htmld'],
  )
  assert.equal((await post('/signin', { tenant: 'first' })).status, 400)
  lateHome = true
  assert.equal((await post('/state')).data.workday, 'Connect')
  const unbound = await post('/start/13', { tenant: 'second', task: 'Inspect settings', model, apiWrites: true })
  assert.match(unbound.data.error, /Connect Workday/)
  assert.equal((await post('/oauth', { tenant: 'second', token: 'fixture' })).status, 400)
  assert.equal(runs.length, 0)
  assert.equal((await post('/disconnect')).status, 200)
  assert.equal(closed, 2)
})
