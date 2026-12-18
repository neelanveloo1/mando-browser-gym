import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chromium } from 'playwright-core'

test(
  'local gym opens a session, queries Workday, changes a setting, meters and saves a graded replay',
  { timeout: 45000 },
  async (t) => {
    const app = spawn(process.execPath, ['--import', './test/offline.mjs', 'local.mjs'], {
      env: { ...process.env, PORT: '0', GYM_SESSION_HASH: '' },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    t.after(() => app.kill())
    const [line] = await Promise.race([
      once(app.stdout, 'data'),
      once(app, 'exit').then(() => {
        throw Error('Local gym failed to start')
      }),
    ])
    const url = String(line).trim().split(' ').at(-1)
    const browser = await chromium.launch(
      process.env.GYM_CHROME ? { executablePath: process.env.GYM_CHROME } : { channel: 'chromium' },
    )
    t.after(() => browser.close())
    const context = await browser.newContext({ reducedMotion: 'reduce' })
    context.setDefaultTimeout(12000)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('response', (res) => {
      if (res.status() >= 400) errors.push([new URL(res.url()).pathname, res.status()])
    })
    const wrongHost = await context.request.get(url.replace('mando-gym.localhost', '127.0.0.1'))
    assert.equal(wrongHost.status(), 403)
    await page.goto(url)
    await page.fill('#task', 'Change the tenant branding to blue')
    await page.selectOption('#models', 'claude')
    await page.click('#run')
    await page.locator('#hostStatus').filter({ hasText: 'Local Chromium' }).waitFor()
    await page.fill('#wdTenant', 'fixture')
    await page.click('#continue')
    await page.fill('#wdUser', 'fixture')
    await page.fill('#wdPass', 'fixture-password')
    await page.check('#remember')
    await page.click('#continue')
    await page.fill('#hostKey', 'fixture-only-key')
    await page.check('#remember')
    await page.click('#continue')
    await page.waitForSelector('#reports:visible')
    assert.match(await page.innerText('#reports'), /Verified blue after reload/)
    assert.match(await page.innerText('#runCost'), /0\.18/)
    await page.click('#pass')
    await page.click('#save')
    await page.waitForSelector('#afterGrade:visible')
    const first = page.url()
    await page.click('#settings')
    await page.click('#endSession')
    await Promise.all([page.waitForEvent('load'), page.click('#endSession')])
    await page.waitForSelector('#sessionClock', { state: 'hidden' })
    await page.goto(url + '/#runs')
    await page.click('.openRun')
    assert.equal(await page.getAttribute('#pass', 'aria-pressed'), 'true')
    await page.click('#toggleCode')
    assert.match(await page.innerText('#codeValue'), /12/)
    assert.match(await page.innerText('#codeValue'), /Get_Organizations/)
    assert.match(await page.innerText('#codeValue'), /Put_Training_Type/)
    assert.match(await page.innerText('#codeValue'), /confirmed/)
    assert.match(await page.innerText('#metrics'), /2 API calls · 1 write/)

    // Both remembered credentials should work in a fresh runner without another form.
    await page.click('#retry')
    await page.click('#run')
    await page.waitForURL((u) => u.hash.startsWith('#run/') && u.href !== first)
    await page.waitForSelector('#reports:visible')
    assert.match(await page.innerText('#reports'), /Verified blue after reload/)
    await page.click('#fail')
    await page.selectOption('#wrong', '2')
    await page.click('#save')
    await page.waitForSelector('#afterGrade:visible')
    await page.click('#back')
    await page.waitForSelector('.openRun')
    assert.equal(await page.locator('.openRun').count(), 2)
    await page.locator('.forget').first().click()
    await page.click('#deleteRun')
    await page.waitForSelector('#deleteDialog', { state: 'hidden' })

    // The runner still has the deleted attempt until the session ends.
    const tab = await context.newPage()
    await tab.goto(url + '/#runs')
    await tab.waitForSelector('.openRun')
    assert.equal(await tab.locator('.openRun').count(), 1)
    await tab.click('.openRun')
    await tab.waitForURL(first)
    assert.deepEqual(errors, [])
  },
)
