// Transient Workday form filling. Only the browser runner imports this module.
// The model driver receives an authenticated page, never the sign-in details.
import { login, ready, requireThat, GymError, tenant } from './browser.mjs'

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
  if (await ready(page)) return
  try {
    if (!loginPage(page.url())) await page.goto(login, { waitUntil: 'domcontentloaded', timeout: 30000 })
    const verify = () => requireThat(loginPage(page.url()), 'Workday is requesting another sign-in step.')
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
    await username.fill(user.trim())
    verify()
    await field.fill(password)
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
