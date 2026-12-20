import { chromium } from 'playwright-core'
import { setTimeout as sleep } from 'node:timers/promises'

// The service allows one active tenant. The route guard and the sign-in
// driver both use the validated ID. We never navigate to an arbitrary URL.
export let tenant = ''
export let login = ''
export function parseTenant(input) {
  const msg = 'Use a GMS tenant ID or the HTTPS Workday implementation login URL.'
  requireThat(typeof input === 'string' && input.length <= 2048, msg)
  let id = input.trim()
  if (id.startsWith('https://')) {
    let u
    try {
      u = new URL(id)
    } catch {
      throw new GymError(msg)
    }
    const path = /^\/wday\/authgwy\/([A-Za-z0-9_-]+)\/(?:login\.htmld|upc\/login)$/.exec(u.pathname)
    requireThat(
      !u.username && !u.password && !u.port && /^(?:wd\d+-)?impl(?:-identity)?\.workday\.com$/.test(u.hostname) && path,
      msg,
    )
    id = path[1]
  }
  requireThat(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id), msg)
  return id
}
export function setTenant(input) {
  tenant = parseTenant(input)
  login = 'https://impl.workday.com/wday/authgwy/' + tenant + '/login.htmld?returnTo=/' + tenant + '/d/home.htmld'
}
export const size = { width: 1280, height: 800 }
export class GymError extends Error {}
export function requireThat(ok, msg) {
  if (!ok) throw new GymError(msg)
}
export function inTenant(url) {
  try {
    const { protocol, hostname, port, pathname, username, password } = new URL(url)
    return (
      !!tenant &&
      protocol === 'https:' &&
      !port &&
      !username &&
      !password &&
      /^(?:wd\d+-)?impl(?:-services[0-9]*)?\.workday\.com$/.test(hostname) &&
      pathname.startsWith('/' + tenant + '/') &&
      !/authgwy|login|signin|logout|%2f|%5c/i.test(pathname)
    )
  } catch {
    return false
  }
}
export async function ready(page) {
  if (!page || page.isClosed()) return false
  if (!inTenant(page.url())) return false
  try {
    for (const f of page.frames()) {
      if (
        await f
          .locator('input[type=password],input[autocomplete=one-time-code],input[autocomplete=current-password]')
          .count()
      )
        return false
    }
    return await page.evaluate(
      () =>
        document.readyState !== 'loading' &&
        document.body.innerText.trim().length > 8 &&
        !/Sign In to Your Account|verify your identity|Enter your password/i.test(document.body.innerText),
    )
  } catch {
    return false
  }
}
// The page stays inside the same non-persistent Chrome context. No cookies or
// passwords are exported to disk, returned to the UI or passed to a provider.
export async function returnHome(page) {
  requireThat(await ready(page), 'Open the Workday session and sign in.')
  const target = new URL('/' + tenant + '/d/home.htmld', page.url())
  requireThat(inTenant(target.href), 'Unexpected Workday tenant.')
  await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.bringToFront()
}

function tenantGateway(u) {
  return (
    u.protocol === 'https:' &&
    !u.port &&
    !u.username &&
    !u.password &&
    /^(?:wd\d+-)?impl(?:-identity)?\.workday\.com$/.test(u.hostname) &&
    u.pathname.startsWith('/wday/authgwy/' + tenant + '/')
  )
}

// Some Workday gateway failures are HTML error pages returned with HTTP 200.
// Retry only the unauthenticated login page, never the form submission.
export async function openGateway(page) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await page.goto(login, { waitUntil: 'domcontentloaded', timeout: 30000 })
      if ((response?.status() ?? 200) < 500) {
        // A redirect chain can finish outside the URL checked by the route guard.
        requireThat(
          tenantGateway(new URL(page.url())) || inTenant(page.url()),
          'Workday redirected outside the selected tenant before sign-in. No password submitted. Check GMS availability.',
        )
        const error =
          page.url().startsWith(login.split('?')[0]) &&
          (await page
            .getByText(/^(internal server error|request timed out\.?|service unavailable)$/i)
            .count()
            .catch(() => 0))
        if (!error) return
      }
    } catch (e) {
      if (e.name !== 'TimeoutError' && !/ERR_(?:TIMED_OUT|CONNECTION_TIMED_OUT)/.test(e.message)) throw e
    }
  }
  throw new GymError(
    'Workday timed out or returned a server error before sign-in. No password submitted. Try again later.',
  )
}

export async function openBrowser() {
  requireThat(tenant, 'Enter your GMS tenant in Connections.')
  // Workday redirects to its outage service before rendering a sign-in form.
  // Check only the first hop, without cookies. Other responses go to Chrome.
  const probe = await fetch(login, { redirect: 'manual', signal: AbortSignal.timeout(5000) }).catch(() => null)
  const target = probe?.headers.get('location')
  await probe?.body?.cancel().catch(() => {})
  if (target) {
    const url = new URL(target, login)
    requireThat(
      url.pathname !== '/wday/drs/outage' && url.pathname !== '/maintenance-page',
      'Workday reports GMS is unavailable for maintenance. No password submitted. Retry when the tenant is back online.',
    )
  }
  const local = Boolean(process.send)
  const launchOptions = process.env.GYM_CHROME
    ? { executablePath: process.env.GYM_CHROME }
    : local
      ? { channel: 'chromium' }
      : {}
  const browser = await chromium.launch(launchOptions).catch(() => {
    throw new GymError(
      local ? 'Chromium could not start. Run npm run browser or check GYM_CHROME.' : 'Chrome could not start.',
    )
  })
  try {
    const page = await newPage(browser)
    await openGateway(page)
    return { browser, page }
  } catch (e) {
    await browser.close()
    throw e
  }
}

export async function capture(page) {
  requireThat(await ready(page), 'Sign in to the GMS tenant in the gym window. Login pages are excluded from runs.')
  const url = page.url()
  const png = await page.screenshot({ type: 'png', scale: 'css', caret: 'hide', timeout: 8000 })
  requireThat(
    page.url() === url && (await ready(page)),
    'The page changed during capture. Check the browser before trying again.',
  )
  return png
}

export function point(p) {
  requireThat(
    p &&
      Number.isInteger(p.x) &&
      Number.isInteger(p.y) &&
      p.x >= 0 &&
      p.y >= 0 &&
      p.x < size.width &&
      p.y < size.height,
    'The model pointed outside the screen.',
  )
  return [p.x, p.y]
}
const aliases = {
  return: 'Enter',
  enter: 'Enter',
  tab: 'Tab',
  ctrl: 'Control',
  control: 'Control',
  cmd: 'Control',
  meta: 'Control',
  super: 'Control',
  shift: 'Shift',
  esc: 'Escape',
  escape: 'Escape',
  space: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
}
export function chord(keys) {
  requireThat(Array.isArray(keys) && keys.length > 0 && keys.length <= 3, 'Unsupported key combination.')
  const combo = keys
    .map((k) => (Object.hasOwn(aliases, String(k).toLowerCase()) ? aliases[k.toLowerCase()] : String(k).toLowerCase()))
    .join('+')
  requireThat(
    /^(?:(?:Control\+)?Shift\+)?(Enter|Tab|Escape|Space|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right)|[a-z0-9])$/.test(
      combo,
    ) || /^Control\+(a|z|ArrowLeft|ArrowRight|Home|End)$/.test(combo),
    'The gym blocked a browser or system shortcut.',
  )
  return process.platform === 'darwin' ? combo.replace(/^Control\+/, 'Meta+') : combo
}
export async function describe(page, a) {
  let where = null
  if (['click', 'double_click', 'triple_click', 'move', 'scroll'].includes(a.type)) where = point(a)
  if (a.type === 'drag') {
    requireThat(Array.isArray(a.path) && a.path.length >= 2, 'Invalid drag path.')
    for (const p of a.path) point(p)
    where = point(a.path[0])
  }
  const info = await page.evaluate((pos) => {
    const raw = pos ? document.elementFromPoint(...pos) : document.activeElement
    const e =
      raw?.closest(
        'button,a,input,textarea,select,[role=button],[role=tab],[role=link],[role=menuitem],[contenteditable=true]',
      ) || raw
    if (!e) return {}
    const label = (
      e.getAttribute('aria-label') ||
      e.getAttribute('placeholder') ||
      e.labels?.[0]?.innerText ||
      (e.matches('input[type=submit],input[type=button]') && e.value) ||
      e.innerText ||
      e.title ||
      ''
    )
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 72)
    // Workday puts the result type under its title. A report can open from either
    // the search menu or the full results page, with the same OK as an edit.
    const modal =
      '[role=dialog],dialog,[aria-modal=true],[data-automation-id="reportPrompts"],[data-automation-id="modal"]'
    const disclosure = raw.closest(
      'summary,[aria-expanded],h1,h2,h3,h4,[role=heading],[data-automation-id$="Header" i],[data-automation-id$="Title" i]',
    )
    const browsing =
      /^(Submenu |Related Actions |Discard Changes\?)/i.test(label) ||
      raw.closest('[data-automation-id="relatedActions"],[data-automation-id="instanceLink"]') ||
      (disclosure &&
        !e.matches('input,textarea,select,[contenteditable=true]') &&
        (disclosure === e || disclosure.innerText.trim() === label) &&
        !disclosure.querySelector('input,select,textarea,[role=switch]'))
    // Workday can render a report's option list outside the dialog. Only use
    // that context for picking a filter, never for an unrelated OK button.
    const picker =
      raw.closest(
        '[role=listbox],[role=option],[role=menu],[role=menuitemradio],[role=radio],input[type=radio],[data-automation-id*="prompt" i]',
      ) ||
      (!label &&
        !e.matches('button,a,[role=button]') &&
        document.activeElement.matches('input[placeholder^="Search" i]'))
    const owner = e.closest(modal) || e.closest('form')
    const isPrompt = (d) => {
      if (!d?.getClientRects().length) return false
      const controls = Array.from(d.querySelectorAll('button,[role=button]'), (b) => b.innerText.trim())
      return controls.includes('Cancel') && controls.includes('OK')
    }
    const dialog =
      picker && !isPrompt(owner)
        ? Array.from(document.querySelectorAll(modal + ',form')).findLast(isPrompt) || owner
        : owner
    const [title, ...fields] = dialog?.innerText.trim().split(/\s*\n\s*/) || []
    const edit = /\b(edit|create|maintain|update|modify|delete|submit|save|change|add|remove)\b/i
    const details =
      !edit.test(label) &&
      ((!dialog && /\bDetails$/i.test(label)) ||
        (label === 'Done' &&
          /\bDetails$/i.test(title) &&
          !edit.test(title) &&
          !dialog.querySelector(
            'input:not([type=hidden],[disabled],[readonly]),textarea,select,[contenteditable=true]',
          )))
    const report =
      dialog?.getAttribute('data-automation-id') === 'reportPrompts' ||
      (title &&
        isPrompt(dialog) &&
        !edit.test(title) &&
        (/^View\s/i.test(title) ||
          document.body.innerText.includes('\n' + title + '\nReport\n') ||
          (/^View As Of\b/i.test(fields[0]) && fields.some((f) => f.replace(/\s*\*$/, '') === title))))
    const search =
      e.matches('[role=searchbox],[type=search],[data-automation-id="globalSearchInput"]') ||
      /^(search|clear search)\b/i.test(label)
    const result =
      !dialog &&
      (/\bSearch Results Layout$/i.test(label) ||
        e.closest('[role=tab],[data-automation-id*="search" i],header [role=link],header a[href]') ||
        e.parentElement?.parentElement?.innerText?.split('\n').some((line) => line.trim() === 'Report'))
    return {
      report: !!(owner && owner === dialog && report),
      navigation: !!(report || details || (browsing && !edit.test(label)) || search || result),
      toggle:
        !(report && picker) &&
        e.matches('input[type=checkbox],input[type=radio],[role=switch],[role=checkbox],[aria-pressed]'),
      label,
      editable: e.matches(
        'textarea,input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=file]),[contenteditable=true]',
      ),
      sensitive:
        e.matches('input[type=password],input[type=file]') ||
        /password|passcode|one.time code|verification code/i.test(label),
      role: e.getAttribute('role') || e.tagName,
    }
  }, where)
  const { type } = a,
    label = info.label || (where ? '(' + where.join(', ') + ')' : '')
  requireThat(!info.sensitive, 'Credential entry and file access are disabled.')
  requireThat(type === 'keypress' || !a.keys?.length, 'Modified pointer actions are disabled.')
  let action
  switch (type) {
    case 'screenshot':
      action = 'Check screen'
      break
    case 'wait':
      action = 'Wait for page'
      break
    case 'move':
      action = 'Hover over ' + label
      break
    case 'scroll':
      action = 'Scroll ' + ((a.scroll_y || a.scroll_x) < 0 ? 'up or left' : 'down or right')
      break
    case 'drag':
      action = 'Drag from ' + label
      break
    case 'click':
    case 'double_click':
    case 'triple_click':
      requireThat(!a.button || ['left', 'right'].includes(a.button), 'Unsupported mouse button.')
      action =
        (a.button === 'right'
          ? 'Right-click '
          : type === 'double_click'
            ? 'Double-click '
            : type === 'triple_click'
              ? 'Triple-click '
              : 'Click ') + label
      break
    case 'type':
      // biome-ignore lint/suspicious/noControlCharactersInRegex: reject control bytes before typing.
      requireThat(typeof a.text === 'string' && !/[\x00-\x08]/.test(a.text), 'Unsupported text input.')
      requireThat(info.editable, 'The model tried to type outside a text field.')
      action = 'Type “' + a.text + '”'
      break
    case 'keypress':
      action = 'Press ' + chord(a.keys)
      break
    default:
      throw new GymError('Unsupported computer action. The run stopped safely.')
  }
  const activating = type.endsWith('click') || (type === 'keypress' && /^Press (Enter|Space)$/.test(action))
  const ask =
    activating && /\b(delete|remove|rescind|terminate|send|approve|reject|sign|pay|publish|deactivate)\b/i.test(label)
  const commit =
    ask ||
    (activating && (/^(save|submit|apply|confirm|update)\b/i.test(label) || (!info.report && /^ok$/i.test(label))))
  const navigation =
    !commit &&
    !info.toggle &&
    type !== 'drag' &&
    (info.navigation ||
      /^(clear search|cancel|discard|close|back|next page|previous page|expand rows|collapse rows|all categories)$/i.test(
        label,
      ) ||
      (type === 'keypress' &&
        (/^Press (Escape|Tab)$/.test(action) || (info.role === 'BODY' && action === 'Press Enter'))))
  return { action, ask, commit, navigation, where, focus: [info.role, info.label] }
}
export async function perform(page, a, signal) {
  const m = page.mouse
  switch (a.type) {
    case 'click':
    case 'double_click':
    case 'triple_click':
      return m.click(...point(a), {
        button: a.button || 'left',
        clickCount: a.type === 'double_click' ? 2 : a.type === 'triple_click' ? 3 : 1,
      })
    case 'move':
      return m.move(...point(a))
    case 'type':
      return page.keyboard.insertText(a.text)
    case 'keypress':
      return page.keyboard.press(chord(a.keys))
    case 'scroll':
      requireThat([a.scroll_x, a.scroll_y].every(Number.isFinite), 'Scroll distance out of range.')
      await m.move(...point(a))
      return m.wheel(a.scroll_x, a.scroll_y)
    case 'drag':
      await m.move(...point(a.path[0]))
      await m.down()
      try {
        for (const p of a.path.slice(1)) {
          signal?.throwIfAborted()
          await m.move(...point(p))
        }
      } finally {
        await m.up()
      }
      return
    case 'wait':
      requireThat(a.seconds == null || (Number.isFinite(a.seconds) && a.seconds >= 0), 'Invalid wait.')
      return sleep((a.seconds ?? 1) * 1000, undefined, { signal })
    case 'screenshot':
      return
    default:
      throw new GymError('Unsupported action.')
  }
}

async function newPage(browser) {
  const context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: 1,
    acceptDownloads: false,
    serviceWorkers: 'block',
    permissions: [],
  })
  const page = await context.newPage()
  context.on('page', (p) => {
    if (p !== page) p.close().catch(() => {})
  })
  page.on('dialog', (d) => d.dismiss().catch(() => {}))
  page.on('download', (d) => d.cancel().catch(() => {}))
  page.setDefaultTimeout(7000)
  await context.route('**/*', async (route) => {
    const r = route.request(),
      u = new URL(r.url())
    const allowed =
      u.protocol === 'https:' && !u.port && /\.(?:workday\.com|workdaycdn\.com|myworkdaycdn\.com)$/.test(u.hostname)
    if (!allowed) return route.abort()
    if (r.isNavigationRequest() && !r.frame().parentFrame() && !inTenant(u.href) && !tenantGateway(u))
      return route.abort()
    return route.continue()
  })
  return page
}

export async function waitForHome(page) {
  await page
    .locator(
      'input[placeholder="Search"], [aria-label="Search Workday"], [role=searchbox], [data-automation-id="globalSearchInput"]',
    )
    .first()
    .waitFor({ timeout: 20000 })
  requireThat(await ready(page), 'Workday has not reached Home yet.')
}

// Carry the signed-in cookies in memory but drop browser history, storage and cached pages.
export async function freshHome(session) {
  const previous = session.page
  const target = new URL('/' + tenant + '/d/home.htmld', previous.url())
  requireThat(inTenant(target.href), 'Unexpected Workday tenant.')
  const page = await newPage(session.browser)
  try {
    await page.context().addCookies(await previous.context().cookies())
    await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await waitForHome(page)
  } catch {
    await page.context().close()
    throw new GymError('Could not open a fresh Workday Home. Reconnect to the tenant.')
  }
  session.page = page
  await previous.context().close()
  return page
}
