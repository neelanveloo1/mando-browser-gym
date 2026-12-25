// One isolated VM per session. The site owns the cookie and serves all public assets.
import http from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  tenant,
  setTenant,
  parseTenant,
  openBrowser,
  freshHome,
  waitForHome,
  ready,
  returnHome,
  requireThat,
  GymError,
} from './browser.mjs'
import { loginPage, providerKey, signIn } from './session.mjs'
import { runs, active, start, decide, root, needsBaseline } from './gym.mjs'
import { models } from './agents.mjs'
import { connectWorkday } from './workday.mjs'

const gate = process.env.GYM_SESSION_HASH
if (!/^[a-f0-9]{64}$/.test(gate)) throw Error('A hosted browser session is required.')
delete process.env.GYM_SESSION_HASH
const keys = new Map()
const pendingKeys = new Map()
function forgetManaged() {
  pendingKeys.clear()
  for (const [model, key] of keys) if (key.startsWith('gym1.')) keys.delete(model)
}
const issuer = { hash: gate, url: process.env.GYM_CONNECTION_URL, ticket: process.env.GYM_CONNECTION_TICKET }
delete process.env.GYM_CONNECTION_URL
delete process.env.GYM_CONNECTION_TICKET
const renewURL = process.env.GYM_RENEW_URL
const checkpointURL = process.env.GYM_CHECKPOINT_URL || (renewURL && new URL('/checkpoint', renewURL))
const runner = process.env.GYM_RUNNER
delete process.env.GYM_RUNNER
delete process.env.GYM_CHECKPOINT_URL
async function checkpoint(data) {
  const result = await fetch(checkpointURL, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { 'X-Gym-Runner': runner, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  }).catch(() => null)
  if (result?.status === 409) throw new GymError((await result.json()).error)
  const reply = result?.ok && (await result.json())
  requireThat(reply?.ok === true, 'Could not verify the tenant reservation. Try again.')
  return reply
}
// Save independently of the viewer. Only replay uploads are retried.
function recorder() {
  let queue = Promise.resolve(),
    next = 0,
    registered = false
  const gaps = new Set()
  async function send(id, part, body) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetch(new URL('/record/' + id + '/' + part, renewURL), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: {
          'X-Gym-Runner': runner,
          'Content-Type': typeof body === 'string' ? 'application/json' : 'image/png',
        },
        body,
      }).catch(() => null)
      if (response?.ok) return
      if (response && response.status < 500 && response.status !== 429) break
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
    }
    throw Error('Replay storage unavailable')
  }
  function screen(id, i) {
    return send(id, i, readFileSync(root + '/' + id + '-' + i + '.png'))
  }
  return {
    track(r, i) {
      queue = queue
        .then(async () => {
          if (!registered || Date.now() >= next) {
            await send(r.id, 'progress', JSON.stringify(r))
            registered = true
            next = Date.now() + 15000
          }
          if (i !== undefined) await screen(r.id, i)
        })
        .catch(() => {
          if (i !== undefined) gaps.add(i)
        })
    },
    async finish(r) {
      await queue
      if (gaps.size && !registered) await send(r.id, 'progress', JSON.stringify(r))
      for (const i of gaps)
        await screen(r.id, i).then(
          () => gaps.delete(i),
          () => {},
        )
      if (gaps.size) r.incompleteFrames = true
      await send(r.id, 'trace', JSON.stringify(r))
    },
  }
}
let expires = Number(process.env.GYM_EXPIRES)
delete process.env.GYM_RENEW_URL
delete process.env.GYM_EXPIRES
let ending,
  lastActivity = Date.now()

// The VM keeps active work alive even if its viewer closes. An abandoned
// idle browser simply expires. No model call or browser action is retried.
async function renew() {
  // A focused tab polling after a failed gateway check must not keep an empty VM alive.
  if (expires - Date.now() <= 120000 && (active || opening || (session && Date.now() - lastActivity < 5 * 60000))) {
    try {
      const r = await fetch(renewURL, {
        method: 'POST',
        headers: { 'X-Gym-Renew': gate },
        redirect: 'error',
        signal: AbortSignal.timeout(18000),
      })
      const status = await r.json()
      if (!r.ok || !(status.expires > Date.now())) throw Error(status.error)
      expires = status.expires
      ending = undefined
    } catch (error) {
      if (!ending) console.warn('gym.renew.failed')
      ending = error.message?.startsWith('Vercel reached')
        ? error.message
        : 'Browser renewal pending. The session will end unless included hosting credits are confirmed.'
    }
  }
  setTimeout(renew, 25000).unref()
}
if (renewURL) setTimeout(renew, 25000).unref()
let session,
  opening = false,
  attempts = 0

async function connect(path, data) {
  requireThat(!active && !opening, 'Wait for the current session.')
  opening = true
  try {
    if (path === '/disconnect') {
      await session?.browser.close()
      forgetManaged()
      session = undefined
      return
    }
    const chosen = parseTenant(data.tenant || tenant)
    const page = session?.page
    if (path === '/connect') {
      if (page && !page.isClosed()) {
        requireThat(chosen === tenant, 'Disconnect before switching tenants.')
        // Home can arrive after sign-in timed out. Never reuse an unbound session.
        if (session.workday || !(await ready(page))) return
      }
      await session?.browser.close()
      forgetManaged()
      session = undefined
      setTenant(chosen)
      session = await openBrowser()
      // The sign-in preview is frozen in a fresh context before /signin can supply any values.
      if (loginPage(session.page.url())) {
        session.preview = await session.page
          .screenshot({
            type: 'jpeg',
            quality: 68,
            timeout: 3000,
            mask: [session.page.locator('input,textarea')],
          })
          .catch(() => null)
      }
      return
    }
    requireThat(page && !page.isClosed() && chosen === tenant, 'Connect the selected tenant first.')
    let identityHost
    if (path === '/home') await returnHome(page)
    else {
      requireThat(!(await ready(page)), 'This tenant is already connected.')
      session.workday = undefined
      forgetManaged()
      session.account = undefined
      requireThat(attempts < 3, 'Start a fresh browser after three sign-in attempts.')
      attempts++
      identityHost = await signIn(page, data)
    }
    await waitForHome(page)
    if (path === '/signin') {
      delete session.preview
      session.workday = connectWorkday(page.url(), tenant, data, identityHost)
      requireThat(
        session.workday,
        'Workday opened but its API region could not be verified. Reconnect before starting a run.',
      )
      session.account = { tenant, user: data.user.trim() }
    }
  } catch (error) {
    if (error instanceof GymError) throw error
    throw new GymError('Could not open Workday. Check the browser and try again.')
  } finally {
    opening = false
    delete data.password
  }
}

async function action(path, data) {
  const page = session?.page
  if (path !== '/state' || data.present) lastActivity = Date.now()
  switch (path) {
    case '/state': {
      const home = !opening && (await ready(page))
      let workday = 'Connect'
      if (opening) workday = 'Opening'
      else if (page && page === session?.page && !page.isClosed()) {
        if (!home) workday = 'Sign in'
        else if (session.workday) workday = 'Ready'
      }
      return {
        hosted: !process.send,
        ending,
        runnerVersion: 13,
        oauth: !!session?.workday?.hasOAuth(),
        supportsReset: !!checkpointURL && !!runner,
        autoReset: !!checkpointURL && !!runner,
        models,
        workday,
        tenant,
        connected: [...keys.keys()],
        // Old tabs without incremental replay support must not download the full recording every second.
        completed: runs.find((r) => r.saved)?.id,
        runs: !data.frames
          ? []
          : runs
              .filter((r) => !r.saved)
              .map((r) => {
                const from = data.frames[r.id]
                return Number.isInteger(from) && from > 0 && from <= r.frame
                  ? { ...r, from, steps: r.steps.slice(from) }
                  : r
              }),
        needsBaseline: needsBaseline(),
      }
    }
    case '/connect':
    case '/signin':
    case '/home':
    case '/disconnect':
      return connect(path, data)
    case '/key': {
      requireThat(!active, 'Finish the current run first.')
      const { model } = data
      requireThat(typeof model === 'string' && Object.hasOwn(models, model), 'Unknown provider.')
      const key = String(data.key || '').trim()
      const request = Symbol()
      pendingKeys.set(model, request)
      if (!key) keys.delete(model)
      else {
        requireThat(/^[!-~]{12,1024}$/.test(key), 'Enter a valid API key.')
        const account = session?.account
        await providerKey(key, model, account, issuer)
        requireThat(
          !active && !opening && pendingKeys.get(model) === request && session?.account === account,
          'Session changed. Connect the key again.',
        )
        keys.set(model, key)
      }
      return
    }
    case '/oauth': {
      const client = session?.workday
      requireThat(
        client &&
          (await ready(page)) &&
          !active &&
          !opening &&
          page === session?.page &&
          client === session.workday &&
          data.tenant === tenant,
        'Connect the tenant before adding Workday OAuth.',
      )
      requireThat(typeof data.token === 'string' && /^[!-~]{0,12000}$/.test(data.token), 'Invalid access token.')
      client.oauth(data.token)
      return
    }
    case '/start/13': {
      // Never silently give an older tab more authority than its controls advertise.
      requireThat(
        !data.practice && !Object.hasOwn(data, 'explore'),
        'Refresh the gym before starting a task. Agents can now save changes in GMS.',
      )
      requireThat(!opening && !active, 'Wait for the current session.')
      requireThat(data.tenant === tenant, 'The connected tenant changed. Check it before running this task.')
      requireThat(data.apiWrites === true, 'Refresh the gym before starting. Agents can now save through Workday APIs.')
      requireThat(
        (await ready(page)) &&
          page === session?.page &&
          session.workday &&
          !opening &&
          !active &&
          data.tenant === tenant,
        'Connect Workday first.',
      )
      const account = session.account
      const value = keys.get(data.model)
      const key = await providerKey(value, data.model, account, issuer)
      requireThat(
        !active && !opening && page === session?.page && account === session.account && value === keys.get(data.model),
        'Session changed. Start the task again.',
      )
      requireThat(typeof data.version === 'string', 'Refresh the gym and choose a model before starting.')
      const id = start(
        data,
        page,
        key,
        session.workday,
        checkpoint,
        () => freshHome(session),
        renewURL ? recorder() : null,
      )
      return { id }
    }
    case '/decision':
      return decide(data.id, data.token, data.stop, data.decline)
    default:
      throw new GymError('Unsupported operation.')
  }
}

async function liveFrame() {
  const page = session?.page
  if (!session?.workday) return session?.preview
  if (opening || !(await ready(page))) return
  const url = page.url()
  const image = await page.screenshot({
    type: 'jpeg',
    quality: 68,
    timeout: 3000,
    caret: 'hide',
    mask: [page.locator('input[type=password],input[autocomplete=one-time-code],input[autocomplete=current-password]')],
    maskColor: '#e8ecf0',
  })
  if ((await ready(page)) && !opening && page === session?.page && page.url() === url) return image
}
function send(res, type, body) {
  res.writeHead(200, { 'Content-Type': type }).end(body)
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  const token = req.headers.authorization || ''
  const hash = createHash('sha256').update(token).digest()
  if (!token.startsWith('Bearer ') || !timingSafeEqual(hash, Buffer.from(gate, 'hex'))) return res.writeHead(403).end()
  const path = req.url
  try {
    if (req.method === 'GET') {
      if (path === '/live.jpg') {
        // A navigation or teardown may interrupt a preview. The player polls again.
        const image = await liveFrame().catch(() => null)
        return image ? send(res, 'image/jpeg', image) : res.writeHead(204).end()
      }
      if (!/^\/[a-f0-9-]{36}-\d+\.png$/.test(path)) return res.writeHead(404).end()
      if (runs.some((r) => r.saved && path.startsWith('/' + r.id + '-'))) return res.writeHead(404).end()
      return send(res, 'image/png', readFileSync(root + path))
    }
    if (req.method !== 'POST') return res.writeHead(405).end()
    requireThat(req.headers['content-type'] === 'application/json', 'Expected JSON.')
    let body = ''
    for await (const chunk of req.setEncoding('utf8')) {
      body += chunk
      requireThat(body.length < 16384, 'Request too long.')
    }
    const data = JSON.parse(body)
    body = ''
    const result = await action(path, data)
    send(res, 'application/json', JSON.stringify(result ?? {}))
  } catch (error) {
    res.writeHead(400, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        error: error instanceof GymError ? error.message : 'Unable to complete this request.',
      }),
    )
  }
})
// Local runners report a private ephemeral port to their parent over IPC.
if (process.send) {
  server.listen(0, '127.0.0.1', () => process.send(server.address().port))
  process.once('disconnect', shutdown)
} else server.listen(Number(process.env.PORT || 4242), '0.0.0.0', () => console.log('Browser session ready'))
async function shutdown() {
  server.close()
  keys.clear()
  active?.control.abort()
  await session?.browser.close()
  if (process.send) process.exit(0)
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
