import test from 'node:test'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { describe } from '../browser.mjs'
import { runnerSource } from '../host/assets.mjs'

test(
  'local gym opens a session, queries Workday, changes a setting, meters and saves a graded replay',
  { timeout: 120000 },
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
    // Workday reuses the OK label for configuration and report prompts.
    await page.setContent(`<form data-automation-id="reportPrompts"><input type="submit" value="OK"></form>
      <div role="dialog"><h2>Edit job family</h2><button data-automation-id="wd-CommandButton_uic_okButton"><span>OK</span></button></div>`)
    const button = page.locator('button')
    const { x, y } = await button.boundingBox()
    const click = { type: 'click', x: Math.ceil(x + 10), y: Math.ceil(y + 8) }
    assert.equal((await describe(page, click)).commit, true)
    await button.focus()
    const enter = { type: 'keypress', keys: ['Enter'] }
    assert.equal((await describe(page, enter)).commit, true)
    await page.locator('input').focus()
    assert.equal((await describe(page, enter)).commit, false)
    await page.setContent(`<div>Results</div><div>Teams</div><div>Report</div>
      <div role="dialog"><h2>Teams</h2><input placeholder="Search"><button>Cancel</button><button>OK</button></div>`)
    const ok = page.getByRole('button', { name: 'OK' })
    await ok.focus()
    assert.equal((await describe(page, enter)).navigation, true)
    await page.evaluate(() =>
      document.body.insertAdjacentHTML(
        'beforeend',
        '<button aria-label="Submenu All Teams">All</button><div role="listbox"><input type="radio"></div><button>OK</button>',
      ),
    )
    const submenu = page.getByLabel('Submenu All Teams')
    await submenu.focus()
    assert.equal((await describe(page, enter)).navigation, true)
    await page.getByRole('radio').focus()
    assert.equal((await describe(page, enter)).navigation, true)
    // The popup has a dialog role of its own. A click can hit the unlabeled icon.
    await page.evaluate(() =>
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div role="dialog"><div role="menu"><span role="radio"><i style="display:block;width:16px;height:16px"></i></span></div></div>',
      ),
    )
    const icon = await page.locator('i').boundingBox()
    const pick = { type: 'click', x: Math.round(icon.x + 5), y: Math.round(icon.y + 5) }
    assert.equal((await describe(page, pick)).navigation, true)
    await ok.last().focus()
    assert.equal((await describe(page, enter)).commit, true)
    await ok.first().focus()
    for (const [title, commit] of [
      ['View Cost Centers', false],
      ['Maintain Cost Centers', true],
      ['View and Edit Teams', true],
      ['Unknown', true],
    ]) {
      await page.locator('h2').evaluate((node, t) => {
        node.textContent = t
      }, title)
      assert.equal((await describe(page, enter)).commit, commit, title)
    }
    assert.equal((await describe(page, pick)).navigation, false)
    await page.locator('input[type=radio]').focus()
    assert.equal((await describe(page, enter)).navigation, false)
    await page
      .locator('div[role=dialog]')
      .first()
      .evaluate((el) => el.remove())
    await submenu.focus()
    assert.equal((await describe(page, enter)).navigation, true)
    await page.setContent(`<div role="dialog"><h2>View Teams</h2><button>Cancel</button><button>OK</button>
      <div role="dialog"><h2>Edit</h2><button>Cancel</button><button>OK</button></div></div>`)
    await ok.last().focus()
    assert.equal((await describe(page, enter)).commit, true)
    await page.setContent(`<div role="dialog"><h2>Teams</h2><label>View As Of *</label><div>Teams *</div>
      <button>Cancel</button><button>OK</button></div>
      <div tabindex="0">Discard Changes? Are you sure you want to discard changes made on this page?</div>`)
    await ok.focus()
    assert.equal((await describe(page, enter)).navigation, true)
    await page.locator('label').evaluate((el) => {
      el.textContent = 'Effective Date'
    })
    assert.equal((await describe(page, enter)).commit, true)
    await page.getByText('Discard Changes?').focus()
    assert.equal((await describe(page, enter)).navigation, true)
    await page.setContent(`<h1 tabindex="0">Federated Search Results Layout</h1>
      <button>Team Details</button><button>Edit Details</button>
      <div role="dialog"><h2>Team Details</h2><button>Done</button></div>`)
    for (const label of ['Federated Search Results Layout', 'Team Details', 'Edit Details', 'Done']) {
      await page.getByText(label, { exact: true }).first().focus()
      assert.equal((await describe(page, enter)).navigation, label !== 'Edit Details', label)
    }
    await page.locator('h2').evaluate((el) => el.insertAdjacentHTML('afterend', '<input>'))
    assert.equal((await describe(page, enter)).navigation, false)
    await page.setContent(`<div aria-expanded="false"><span tabindex="0">Details by region</span></div>
      <div aria-expanded="true"><h2>Settings</h2><button>Enable</button></div>`)
    await page.locator('span').focus()
    assert.equal((await describe(page, enter)).navigation, true)
    await page.locator('button').focus()
    assert.equal((await describe(page, enter)).navigation, false)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('response', (res) => {
      if (res.status() >= 400) errors.push([new URL(res.url()).pathname, res.status()])
    })
    const wrongHost = await context.request.get(url.replace('mando-gym.localhost', '127.0.0.1'))
    assert.equal(wrongHost.status(), 403)
    await page.goto(url)
    await page.locator('#intro img, #records').evaluateAll((images) => Promise.all(images.map((img) => img.decode())))
    for (const width of [320, 390, 820, 1280]) {
      await page.setViewportSize({ width, height: 820 })
      await page.locator('#run').waitFor()
      assert(await page.locator('#run').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight))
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
    await page.fill('#task', 'Change the tenant branding to blue')
    assert.equal(await page.locator('#models option').count(), 10)
    for (const version of [
      'gemini-4-carbon',
      'gemini-helium',
      'gemini-4-hydrogen',
      'gpt-6.2-sol',
      'gpt-6.1-terra',
      'claude-opus-5-6',
    ]) {
      await page.selectOption('#models', version)
      assert.equal(await page.innerText('#modelChoice'), await page.locator('#models option:checked').innerText())
    }
    await page.click('#run')
    await page.locator('#hostStatus').filter({ hasText: 'Local Chromium' }).waitFor()
    assert.equal(await page.inputValue('#hostModel'), 'claude-opus-5-6')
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
    assert.match(await page.innerText('#runCost'), /0\.18/)
    await page.click('#costs')
    assert.match(await page.innerText('#totals'), /1 attempt/)
    assert.match(await page.innerText('#charges'), /0\.18/)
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
    assert.equal(await page.inputValue('#models'), 'claude-opus-5-6')
    await page.selectOption('#models', 'claude-sonnet-5-6')
    await page.click('#run')
    await page.waitForURL((u) => u.hash.startsWith('#run/') && u.href !== first)
    await page.click('#decline')
    await page.waitForSelector('#reports:visible')
    assert.match(await page.innerText('#reports'), /Verified blue after reload/)
    assert.match(await page.innerText('#runCost'), /0\.09/)
    assert.match(await page.innerText('#tabs'), /Sonnet 5.6/)
    assert.match(await page.innerText('#tabs'), /Opus 5.6/)
    assert(await page.isHidden('#attempt'))
    await page.click('#costs')
    assert.equal(await page.locator('#totals .subtotal').count(), 2)
    await page.click('#closeLedger')
    await page.click('#fail')
    await page.selectOption('#wrong', '2')
    await page.click('#save')
    await page.waitForSelector('#afterGrade:visible')
    await page.click('#back')
    await page.waitForSelector('.openRun')
    assert.equal(await page.locator('.openRun').count(), 2)
    await page.selectOption('#findModel', 'claude-sonnet-5-6')
    assert.equal(await page.locator('.openRun').count(), 1)
    assert.match(await page.innerText('.rowModel'), /Sonnet 5.6/)
    await page.selectOption('#findModel', '')
    await page.locator('.forget').first().click()
    await page.click('#deleteRun')
    await page.waitForSelector('#deleteDialog', { state: 'hidden' })

    // The runner still has the deleted attempt until the session ends.
    // A deletion from an earlier tab must survive renewal past its original expiry.
    await page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem('gym.deleted'))
      localStorage.setItem('gym.deleted', JSON.stringify({ ...data, expires: Date.now() - 1 }))
    })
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
        await tab.fill('#task', 'Rename Orientation to Onboarding and check that it reads clearly')
        await tab.selectOption('#resetScope', 'auto')
      }
      assert.equal(await tab.inputValue('#resetScope'), 'auto')
      await tab.waitForSelector('#resetHint:visible')
      await tab.click('#run')
      await tab.waitForSelector('#resetStatus[data-status="verified"]:visible')
      assert.match(await tab.innerText('#resetStatus'), /Tracked records restored/)
      assert.match(await tab.innerText('#reports'), /Changed the training type to Onboarding/)
      assert.deepEqual(await tab.locator('.field > div').allTextContents(), ['BeforeOrientation', 'AfterOnboarding'])
      await tab.click('#pass')
      await tab.click('#save')
      await tab.waitForSelector('#afterGrade:visible')
    }
    const comparisonUrl = tab.url()
    await tab.click('#retry')
    await tab.fill('#task', 'Browser reset rehearsal')
    await tab.click('#run')
    for (const text of [/metered browser cleanup/, /Click Restore green/i, /Confirm restored/]) {
      const panel = tab.locator('#access').filter({ hasText: text })
      await panel.locator('#approve').click()
    }
    await tab.waitForSelector('#resetStatus[data-status="reviewed"]:visible')
    assert.match(await tab.innerText('#resetStatus'), /Task \$0\.18 · Cleanup \$0\.12/)
    assert.match(await tab.innerText('#reports'), /Changed the theme/)
    await tab.waitForSelector('.pair button:last-child img')
    assert.equal(await tab.locator('.pair button').count(), 2)
    const lastTask = await tab.locator('.pair button:last-child').getAttribute('value')
    await tab.click('.pair button:last-child')
    assert.equal(await tab.inputValue('#seek'), lastTask)
    assert(Number(lastTask) < Number(await tab.getAttribute('#seek', 'max')))
    await tab.click('#retry')
    await tab.click('#settings')
    await tab.selectOption('#hostModel', 'gpt-6.2-sol')
    await tab.fill('#hostKey', 'fixture-key-openai')
    await tab.click('#continue')
    await tab.waitForSelector('#connections', { state: 'hidden' })
    assert.equal(await tab.inputValue('#models'), 'claude-opus-5-6')
    const sent = tab.waitForRequest('**/start')
    await tab.route('**/start', (route) => route.fulfill({ json: { error: 'Intercepted' } }))
    await tab.click('#run')
    assert.equal((await sent).postDataJSON().model, 'claude')
    assert.equal((await sent).postDataJSON().version, 'claude-opus-5-6')
    const oldState = page.waitForResponse((res) => new URL(res.url()).pathname === '/state')
    await page.reload()
    const legacy = await (await oldState).json()
    assert(!legacy.supportsReset && !legacy.runs.some((r) => r.reset))
    await tab.click('#settings')
    await tab.click('#endSession')
    await Promise.all([tab.waitForEvent('load'), tab.click('#endSession')])
    await tab.goto(comparisonUrl)
    await tab.waitForSelector('#resetStatus[data-status="verified"]:visible')
    await tab.waitForSelector('.field')
    assert.deepEqual(await tab.locator('.field > div').allTextContents(), ['BeforeOrientation', 'AfterOnboarding'])
    const download = tab.waitForEvent('download')
    await tab.click('#downloadTrace')
    const packet = JSON.parse(await readFile(await (await download).path(), 'utf8'))
    assert.equal(packet.version, 'claude-opus-5-6')
    assert.equal(packet.format, 'config-gym/1')
    assert.equal(packet.runnerSHA256, runnerSource(process.cwd(), true).sha256)
    assert.equal(packet.oauth, false)
    assert.deepEqual(packet.reset.preflight, packet.reset.resources)
    assert.match(await tab.innerText('#meta'), new RegExp(packet.runnerSHA256.slice(0, 10), 'i'))
    assert.match(await tab.innerText('#resetStatus'), /before the agents started/)
    assert.equal(packet.review.verdict, 'pass')
    assert.equal(packet.reset.status, 'verified')
    assert.equal(packet.metrics.writes, 1)
    assert.equal(packet.metrics.scripts, 1)
    assert.match(packet.instructions, /Chrome.*workday_code/)
    assert.doesNotMatch(JSON.stringify(packet), /fixture-password|fixture-only-key/)
    for (const width of [320, 390, 1280]) {
      await tab.setViewportSize({ width, height: 810 })
      assert(await tab.evaluate(() => document.body.scrollWidth <= innerWidth))
    }
    await tab.click('#back')
    // Human-only review with saved changes still shows exact readback, without any AI calls for grading.
    await tab.unroute('**/start')
    await tab.click('#newTask')
    await tab.selectOption('#models', 'claude-opus-5-6')
    // Lose one screen, then end the VM. The final receipt and grade must still be on disk.
    await tab.route('**/*-0.png', (route) => route.fulfill({ status: 404 }))
    await tab.fill('#task', 'Rename Orientation to Onboarding')
    assert.equal(await tab.inputValue('#resetScope'), '')
    await tab.click('#run')
    await tab.waitForSelector('.field')
    assert.deepEqual(await tab.locator('.field > div').allTextContents(), ['BeforeOrientation', 'AfterOnboarding'])
    await tab.click('#grade')
    await tab.click('#fail')
    await tab.fill('#note', 'Needs review')
    await tab.click('#save')
    await tab.waitForSelector('#afterGrade:visible')
    const incomplete = tab.url()
    await tab.click('#settings')
    await tab.click('#endSession')
    await Promise.all([tab.waitForEvent('load'), tab.click('#endSession')])
    await tab.goto(incomplete)
    await tab.waitForSelector('.field')
    assert.match(await tab.innerText('#resetStatus'), /screens could not be saved/)
    assert.match(await tab.innerText('#metrics'), /1 confirmed/)
    assert.equal(await tab.getAttribute('#fail', 'aria-pressed'), 'true')
    assert.equal(await tab.inputValue('#note'), 'Needs review')
    assert.deepEqual(errors, [])
  },
)
