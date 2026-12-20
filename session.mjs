// Transient Workday form filling. Only the browser runner imports this module.
// The model driver receives an authenticated page, never the sign-in details.
import { openGateway, ready, requireThat, GymError, tenant } from './browser.mjs'

// Check the same binding again at task start. Never send ordinary provider keys to the issuer.
export async function providerKey(value, model, account, issuer) {
  if (!value?.startsWith('gym1.')) return value
  try {
    if (!account || !issuer?.url || !issuer.ticket) throw Error()
    const response = await fetch(issuer.url, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + issuer.ticket, 'Content-Type': 'application/json' },
      body: JSON.stringify({ hash: issuer.hash, tenant: account.tenant, user: account.user, value, model }),
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw Error()
    const { key } = await response.json()
    if (typeof key !== 'string' || !/^[!-~]{12,1024}$/.test(key)) throw Error()
    return key
  } catch {
    throw new GymError('Cannot open this connection. Check the signed-in account or replace the expired key.')
  }
}

export function loginPage(url) {
  try {
    const u = new URL(url)
    return (
      !!tenant &&
      !u.username &&
      !u.password &&
      !u.port &&
      u.protocol === 'https:' &&
      /^(?:wd\d+-)?impl-identity\.workday\.com$/.test(u.hostname) &&
      u.pathname === '/wday/authgwy/' + tenant + '/upc/login'
    )
  } catch {
    return false
  }
}

// Only the server binds the same login to Workday Web Services after Home is verified.
export async function signIn(page, { user, password } = {}) {
  requireThat(
    typeof user === 'string' &&
      user.trim() &&
      user.length <= 128 &&
      typeof password === 'string' &&
      password.length > 0 &&
      password.length <= 1024,
    'Enter your Workday sign-in details.',
  )
  requireThat(!(await ready(page)), 'Home opened before sign-in. Reconnect to verify your account.')
  try {
    if (!loginPage(page.url())) await openGateway(page)
    const verify = () =>
      requireThat(loginPage(page.url()), 'Workday did not show the expected GMS sign-in page. No password submitted.')
    verify()
    const username = page
      .getByLabel('Username', { exact: true })
      .or(page.locator('input[autocomplete=username],input[data-automation-id=username],input[name=username]'))
    const field = page.locator('input[type=password]')
    const submit = page.getByRole('button', { name: 'Sign In', exact: true })
    await field.waitFor({ state: 'visible', timeout: 15000 })
    const close = page.getByRole('button', { name: 'Close', exact: true })
    if ((await close.count()) === 1 && (await close.isVisible())) await close.click({ timeout: 2500 })
    requireThat(
      (await username.count()) === 1 && (await submit.count()) === 1,
      'Workday login controls changed. No password submitted.',
    )
    verify()
    const safeForm = (control) =>
      control.evaluate((element) => {
        const target = element.getAttribute('formaction') ?? element.form?.getAttribute('action')
        return !target || new URL(target, document.baseURI).origin === location.origin
      })
    const verifyForm = async () =>
      requireThat(
        (await safeForm(submit)) && (await safeForm(field)),
        'Unexpected Workday form destination. No password submitted.',
      )
    await verifyForm()
    verify()
    await username.fill(user.trim())
    verify()
    await field.fill(password)
    verify()
    await verifyForm()
    verify()
    // Home may redirect to the shared impl host. Keep only the verified identity hostname.
    const identityHost = new URL(page.url()).hostname
    await submit.click({ timeout: 5000 })
    const until = Date.now() + 35000
    while (Date.now() < until && !page.isClosed()) {
      if (await ready(page)) return identityHost
      if (
        loginPage(page.url()) &&
        (await page.getByText(/invalid user|incorrect password|try again|account is locked/i).count())
      ) {
        throw new GymError('Workday rejected the login. Sign-in was not repeated. Check your username and password.')
      }
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    throw new GymError('Workday did not reach Home. Check for a verification step. Sign-in was not repeated.')
  } catch (e) {
    // Driver errors can include form values. Never log or forward them.
    if (e instanceof GymError) throw e
    throw new GymError('Workday sign-in did not complete. Check the login window.')
  }
}
