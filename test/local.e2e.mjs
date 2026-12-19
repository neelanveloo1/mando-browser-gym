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
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 820 })
      await page.selectOption('#resetScope', 'auto')
      assert(await page.isVisible('#resetHint'))
      assert(
        await page.evaluate(() => {
          const scope = document.querySelector('#resetScope')
          return (
            document.body.scrollWidth <= innerWidth &&
            scope.getBoundingClientRect().right <= document.querySelector('#mic').getBoundingClientRect().left
          )
        }),
      )
    }
    await page.selectOption('#resetScope', '')
    assert.equal(await page.inputValue('#judge'), '')
    await page.selectOption('#judge', 'claude')
    const newRubrics = []
    context.on('request', (req) => {
      if (new URL(req.url()).pathname === '/rubric') newRubrics.push(req.postDataJSON().task)
    })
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
    await page.click('#decline')
    await page.waitForSelector('#reports:visible')
    assert.match(await page.innerText('#reports'), /Verified blue after reload/)
    assert.match(await page.innerText('#checks > .benchmark'), /Unverified/)
    assert.match(await page.innerText('#runCost'), /0\.18/)
    await page.click('#costs')
    assert.match(await page.innerText('#totals'), /1 attempt · 2 checks/)
    assert.match(await page.innerText('#charges'), /Task \$0\.18 · Outcome check · Claude \$0\.36/)
    assert.match(await page.innerText('#charges'), /\$0\.54/)
    await page.click('#closeLedger')
    await page.click('#pass')
    await page.click('#save')
    await page.waitForSelector('#afterGrade:visible')
    const first = page.url()
    await page.click('#settings')
    await page.click('#oauthPanel summary')
    await page.fill('#oauthToken', 'fixture-optional-token')
    await page.press('#oauthToken', 'Enter')
    await page.locator('#oauthButton').filter({ hasText: 'Disconnect token' }).waitFor()
    await page.click('#oauthButton')
    await page.locator('#oauthButton').filter({ hasText: 'Connect token' }).waitFor()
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
    assert.match(await page.innerText('#metrics'), /2 API calls · 1 write attempt · 1 confirmed/)
    assert.match(await page.innerText('#timing'), /Setup .*Agent .*Reviewer wait .*Cleanup/)

    // Both remembered credentials should work in a fresh runner without another form.
    await page.click('#retry')
    assert.equal(await page.inputValue('#judge'), 'claude')
    await page.click('#run')
    await page.waitForURL((u) => u.hash.startsWith('#run/') && u.href !== first)
    await page.click('#decline')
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
    // Simulate a background tab loaded before the reset release.
    await page.route('**/state', (route) => {
      const headers = route.request().headers()
      delete headers['x-gym-replay']
      return route.continue({ headers })
    })
    for (let attempt = 0; attempt < 2; attempt++) {
      await tab.click('#retry')
      if (!attempt) {
        await tab.fill('#task', 'Rename Orientation to Onboarding')
        await tab.selectOption('#resetScope', 'auto')
      }
      assert.equal(await tab.inputValue('#resetScope'), 'auto')
      await tab.waitForSelector('#resetHint:visible')
      await tab.click('#run')
      await tab.waitForSelector('#resetStatus[data-status="verified"]:visible')
      assert.match(await tab.innerText('#resetStatus'), /Original records restored/)
      assert.match(await tab.innerText('#reports'), /Changed the training type to Onboarding/)
      assert.match(await tab.innerText('#checks > .benchmark'), /Satisfied/)
      assert.match(await tab.innerText('#timing'), /Outcome check/)
      await tab.click('#pass')
      await tab.click('#save')
      await tab.waitForSelector('#afterGrade:visible')
    }
    assert.equal(newRubrics.length, 2)
    const comparisonUrl = tab.url()
    const frozen = await tab.locator('.benchmark summary').first().innerText()
    await tab.click('#retry')
    await tab.fill('#task', 'Browser reset rehearsal')
    await tab.selectOption('#judge', '')
    await tab.click('#run')
    for (const text of [/metered browser cleanup/, /Click Restore green/i, /Confirm restored/]) {
      const panel = tab.locator('#access').filter({ hasText: text })
      await panel.locator('#approve').click()
    }
    await tab.waitForSelector('#resetStatus[data-status="reviewed"]:visible')
    assert.match(await tab.innerText('#resetStatus'), /Task \$0\.18 · Cleanup \$0\.12/)
    assert.match(await tab.innerText('#reports'), /Changed the theme/)
    assert.equal(await tab.locator('.assessment').count(), 0)
    await tab.click('#retry')
    assert.equal(await tab.inputValue('#judge'), '')
    await tab.click('#settings')
    await tab.selectOption('#hostModel', 'openai')
    await tab.fill('#hostKey', 'fixture-key-openai')
    await tab.click('#continue')
    await tab.waitForSelector('#connections', { state: 'hidden' })
    assert.equal(await tab.inputValue('#models'), 'claude')
    const sent = tab.waitForRequest('**/start')
    await tab.route('**/start', (route) => route.fulfill({ json: { error: 'Intercepted' } }))
    await tab.click('#run')
    const { model, judge } = (await sent).postDataJSON()
    assert.deepEqual({ model, judge }, { model: 'claude', judge: '' })
    const oldState = page.waitForResponse((res) => new URL(res.url()).pathname === '/state')
    await page.reload()
    const legacy = await (await oldState).json()
    assert(!legacy.supportsReset && !legacy.runs.some((r) => r.reset))
    await tab.click('#settings')
    await tab.click('#endSession')
    await Promise.all([tab.waitForEvent('load'), tab.click('#endSession')])
    await tab.goto(comparisonUrl)
    await tab.waitForSelector('#resetStatus[data-status="verified"]:visible')
    assert.match(await tab.innerText('#checks > .benchmark'), /Satisfied/)
    assert.match(await tab.innerText('#runCost'), /Outcome check/)
    assert.equal(await tab.getAttribute('#pass', 'aria-pressed'), 'true')
    await tab.click('#regrade')
    await tab.getByText('Replay regrade · Satisfied').first().waitFor()
    assert.match(await tab.textContent('#checks'), /Matches the stored training type/)
    await tab.reload()
    await tab.getByText('Replay regrade · Satisfied').first().waitFor()
    assert.equal(await tab.getAttribute('#pass', 'aria-pressed'), 'true')
    assert.match(await tab.innerText('#runCost'), /Regrade \$0\.18/)
    assert.match(await tab.textContent('#checks'), /Answer claims/)
    assert.equal(await tab.locator('.benchmark summary').first().innerText(), frozen)
    await tab.click('#settings')
    await tab.selectOption('#hostModel', 'gemini')
    await tab.fill('#hostKey', 'fixture-gemini-key')
    await tab.click('#continue')
    await tab.waitForSelector('#connections', { state: 'hidden' })
    await tab.click('#panelGrade')
    await tab.getByText('Replay regrade · Unverified', { exact: true }).first().waitFor()
    assert.equal(await tab.locator('.benchmark summary').first().innerText(), frozen)
    assert.match(await tab.innerText('#checks'), /1 disputed/)
    assert.equal(newRubrics.length, 2)
    await tab.reload()
    await tab.waitForSelector('#checks .scores')
    assert.match(await tab.innerText('#checks'), /1 disputed/)
    assert.equal(await tab.getAttribute('#pass', 'aria-pressed'), 'true')
    for (const width of [320, 390, 1280]) {
      await tab.setViewportSize({ width, height: 810 })
      assert(await tab.evaluate(() => document.body.scrollWidth <= innerWidth))
    }
    await tab.click('#back')
    await tab.click('#calibration summary')
    assert.match(await tab.innerText('#calibration'), /inconclusive/)
    assert.deepEqual(errors, [])
  },
)
