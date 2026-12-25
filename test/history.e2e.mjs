import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import http from 'node:http'
import { chromium } from 'playwright-core'
import worker from '../site/dist/server/index.js'
import { DB } from '../site/scripts/database.mjs'

// Exercise the hosted path with two identities, three isolated profiles, real
// Chromium and the private runner. Only the test gateway can supply identity.
test('hosted replays outlive the VM and are private to the signed-in visitor', { timeout: 120000 }, async (t) => {
  const files = new Map()
  const BUCKET = {
    put: (k, v) => files.set(k, v),
    get: (k) => (files.has(k) ? new Response(files.get(k)) : null),
    delete: (keys) => {
      for (const key of [keys].flat()) files.delete(key)
    },
    list: ({ prefix }) => ({ objects: [...files.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
  }
  const env = {
    DB,
    BUCKET,
    GYM_VAULT_KEY: 'ab'.repeat(32),
    TRUSTED_IDENTITY: true,
    LAUNCHER: 'https://launcher.invalid',
    GYM_BROKER: 'test',
  }
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const response = await worker.fetch(
      new Request(url + req.url, {
        method: req.method,
        headers: req.headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      }),
      env,
    )
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port
  let port, runner
  const local = fetch
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    if (target === env.LAUNCHER) {
      const { hash, runner: token, check, end } = JSON.parse(init.body)
      if (check) return Response.json({})
      if (end) {
        runner.kill()
        return Response.json({ ended: true })
      }
      const expires = Date.now() + 300000
      runner = fork('./server.mjs', [], {
        execArgv: ['--import', './test/offline.mjs'],
        env: {
          ...process.env,
          GYM_SESSION_HASH: hash,
          GYM_RUNNER: token,
          GYM_RENEW_URL: url + '/renew',
          GYM_EXPIRES: expires,
        },
      })
      t.after(() => runner.kill())
      ;[port] = await once(runner, 'message')
      return Response.json({ endpoint: 'https://fixture.vercel.run', expires })
    }
    assert.equal(new URL(target).hostname, 'fixture.vercel.run')
    return local('http://127.0.0.1:' + port + new URL(target).pathname, init)
  })
  const browser = await chromium.launch(
    process.env.GYM_CHROME ? { executablePath: process.env.GYM_CHROME } : { channel: 'chromium' },
  )
  t.after(() => browser.close())
  const errors = []
  async function device(user) {
    const page = await browser.newPage({ extraHTTPHeaders: user ? { 'oai-authenticated-user-id': user } : {} })
    page.setDefaultTimeout(12000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(url)
    await page.waitForSelector('#loading', { state: 'hidden' })
    return page
  }
  const guest = await device()
  await guest.fill('#task', 'Rename Orientation to Onboarding')
  await guest.click('#run')
  await guest.waitForSelector('#signIn')
  assert.equal((await guest.request.post(url + '/history', { headers: { origin: url }, data: {} })).status(), 401)
  const page = await device('alice')
  await page.fill('#task', 'Rename Orientation to Onboarding')
  await page.click('#run')
  await page.fill('#wdTenant', 'fixture')
  await page.click('#continue')
  await page.fill('#wdUser', 'fixture')
  await page.fill('#wdPass', 'fixture-password')
  await page.check('#remember')
  await page.click('#continue')
  await page.fill('#hostKey', 'fixture-only-key')
  assert(!(await page.isChecked('#remember')))
  await page.check('#remember')
  await page.click('#continue')
  await page.waitForSelector('#reports:visible')
  const link = page.url()
  const id = link.split('/').at(-1)
  const other = await device('bob')
  const post = (p, path, data = {}) =>
    p.evaluate(
      async ({ path, data }) => {
        const send = (path, account) =>
          fetch('/' + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'X-Gym-Account': account },
            body: JSON.stringify(data),
          })
        const { account } = await (await send('state', '')).json()
        const response = await send(path, account)
        return [response.status, await response.json()]
      },
      { path, data },
    )
  assert.deepEqual((await post(other, 'history'))[1].runs, [])
  for (const part of ['trace', '0', 'review', 'delete']) {
    const [status] = await post(other, 'history/' + id + '/' + part, { verdict: 'pass', note: 'forbidden' })
    assert.equal(status, 404)
  }
  await page.click('#settings')
  await page.click('#endSession')
  await Promise.all([page.waitForEvent('load'), page.click('#endSession')])
  const second = await device('alice')
  await second.fill('#findTask', 'Onboarding')
  await second.click('.openRun')
  await second.waitForSelector('#image img')
  assert.equal(second.url(), link)
  assert.match(await second.innerText('#reports'), /Changed the training type/)
  assert.match(await second.innerText('#runCost'), /\$/)
  await second.click('#fail')
  await second.fill('#note', 'missing field')
  await second.click('#save')
  await second.waitForSelector('#afterGrade:visible')
  await page.reload()
  await page.waitForSelector('#image img')
  assert.equal(await page.inputValue('#note'), 'missing field')
  await page.click('#back')
  await page.fill('#findTask', 'missing field')
  assert.equal(await page.locator('.openRun').count(), 1)
  await page.goto(link)
  await page.waitForSelector('#image img')
  assert.equal(await page.inputValue('#note'), 'missing field')
  assert.doesNotMatch(JSON.stringify([...files.values()]), /fixture-password|fixture-only-key/)
  await page.click('#back')
  await page.click('.forget')
  await page.click('#deleteRun')
  await page.waitForSelector('.blankSlate')
  assert.equal(files.size, 0)
  assert.deepEqual((await post(second, 'history'))[1].runs, [])
  // Explicitly copy an old profile-local recording, including its grade and frame.
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    const frame = await new Promise((resolve) => canvas.toBlob(resolve))
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('mando-browser-gym', 1)
      open.onupgradeneeded = () => {
        open.result.createObjectStore('runs', { keyPath: 'id' })
        open.result.createObjectStore('frames')
      }
      open.onsuccess = () => {
        const tx = open.result.transaction(['runs', 'frames'], 'readwrite')
        tx.objectStore('runs').put({
          id: 'older',
          model: 'claude',
          task: 'Legacy recording',
          start: 1,
          end: 2,
          steps: [],
          frame: 0,
          review: { verdict: 'pass', note: 'Legacy note' },
          password: 'fixture-password',
        })
        tx.objectStore('frames').put(frame, ['older', 0])
        tx.oncomplete = resolve
        tx.onabort = reject
      }
    })
  })
  await page.reload()
  await page.click('#importRuns')
  assert.equal(files.size, 0)
  await page.click('#confirmImport')
  await page.waitForSelector('.openRun')
  await page.reload()
  await page.waitForSelector('.openRun')
  assert(await page.isHidden('#importRuns'))
  await second.goto(url + '/?reopen#run/older')
  await second.waitForSelector('#image img')
  assert.equal(await second.inputValue('#note'), 'Legacy note')
  assert.doesNotMatch(JSON.stringify([...files.values()]), /fixture-password/)
  assert.deepEqual((await post(other, 'history'))[1].runs, [])
  assert.deepEqual((await post(other, 'connections'))[1].saved, [])
  // Fresh cookie jar, same identity. Only references cross the browser.
  const reuse = []
  second.on('request', (req) => {
    if (['/key', '/signin'].includes(new URL(req.url()).pathname)) reuse.push(req.postDataJSON())
  })
  await second.click('#back')
  await second.click('#newTask')
  await second.fill('#task', 'Rename Orientation to Onboarding')
  await second.click('#run')
  await second.waitForSelector('#reports:visible')
  assert.deepEqual(reuse, [
    { tenant: 'fixture', vault: 'use' },
    { model: 'claude', vault: 'use' },
  ])
  assert.match(await second.innerText('#reports'), /Changed the training type/)
  // Seed one save in the prior device-only format through the original API.
  const [, prior] = await post(second, 'key', { model: 'gemini', key: 'previous-test-key', remember: true })
  assert(prior.sealed)
  await second.evaluate(async (sealed) => {
    const { account } = await (
      await fetch('/state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    ).json()
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('mando-connections-' + account, 1)
      open.onsuccess = () => {
        const tx = open.result.transaction('connections', 'readwrite')
        tx.objectStore('connections').put({ id: 'gemini', sealed })
        tx.oncomplete = resolve
        tx.onabort = reject
      }
    })
  }, prior.sealed)
  await second.click('#settings')
  await second.click('#endSession')
  await Promise.all([second.waitForEvent('load'), second.click('#endSession')])
  await second.click('#settings')
  await second.click('#linkDevice')
  await second.waitForSelector('#linkDevice', { state: 'hidden' })
  await second.waitForSelector('#savedList button[value=gemini]')
  const remove = second.locator('#savedList button[value=claude]')
  await remove.click()
  await remove.click()
  await remove.waitFor({ state: 'hidden' })
  assert.deepEqual((await post(page, 'connections'))[1].saved, [
    { id: 'gemini', tenant: null },
    { id: 'login', tenant: 'fixture' },
  ])
  assert.deepEqual(errors, [])
})
