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
import { loginPage, signIn } from './session.mjs'
import { runs, active, start, decide, root, needsBaseline } from './gym.mjs'
import { models } from './agents.mjs'
import { connectWorkday } from './workday.mjs'
import { replayEvidence } from './reset.mjs'
import { prepare, validateRubric, assess } from './evaluate.mjs'

const gate = process.env.GYM_SESSION_HASH
if (!/^[a-f0-9]{64}$/.test(gate)) throw Error('A hosted browser session is required.')
delete process.env.GYM_SESSION_HASH
const keys = new Map()
const pendingCosts = new Map()
function providers({ judge, providers }) {
  const ids = judge === 'panel' ? providers : [judge]
  requireThat(
    Array.isArray(ids) &&
      ids.length >= (judge === 'panel' ? 2 : 1) &&
      new Set(ids).size === ids.length &&
      ids.every((id) => keys.has(id)),
    'Connect the selected evaluators first.',
  )
  return Object.fromEntries(ids.map((id) => [id, keys.get(id)]))
}
function assessment(data) {
  if (!data.judge) return
  const { plan, task, judge } = data
  validateRubric(plan, tenant, task)
  const judges = providers(data)
  const charges = pendingCosts.get(plan.id)
  return { plan, judges, panel: judge === 'panel', charges }
}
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
      session = undefined
      return
    }
    const chosen = parseTenant(data.tenant || tenant)
    const page = session?.page
    if (path === '/connect') {
      if (page && !page.isClosed()) {
        requireThat(chosen === tenant, 'Disconnect before switching tenants.')
        return
      }
      await session?.browser.close()
      session = undefined
      setTenant(chosen)
      session = await openBrowser()
      return
    }
    requireThat(page && !page.isClosed() && chosen === tenant, 'Connect the selected tenant first.')
    let identityHost
    if (path === '/home') await returnHome(page)
    else {
      requireThat(!(await ready(page)), 'This tenant is already connected.')
      session.workday = undefined
      requireThat(attempts < 3, 'Start a fresh browser after three sign-in attempts.')
      attempts++
      identityHost = await signIn(page, data)
    }
    await waitForHome(page)
    if (path === '/signin') session.workday = connectWorkday(page.url(), tenant, data, identityHost)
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
      const workday = opening
        ? 'Opening'
        : !page || page.isClosed()
          ? 'Connect'
          : (await ready(page))
            ? 'Ready'
            : 'Sign in'
      return {
        hosted: !process.send,
        ending,
        runnerVersion: 9,
        goldVersion: 2,
        oauth: !!session?.workday?.hasOAuth(),
        supportsReset: !!checkpointURL && !!runner,
        autoReset: !!checkpointURL && !!runner,
        models,
        workday,
        tenant,
        connected: [...keys.keys()],
        setupFees: [...pendingCosts.values()].flat(),
        // Old tabs without incremental replay support must not download the full recording every second.
        runs: !data.frames
          ? []
          : runs.map((r) => {
              const from = data.frames[r.id]
              if (r.experiment?.packet && r.experiment.packet.digest === data.packets?.[r.id]) {
                const {packet,...experiment} = r.experiment
                r = {...r, experiment:{...experiment,cached:packet.digest}}
              }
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
      if (!key) keys.delete(model)
      else {
        requireThat(/^[!-~]{12,1024}$/.test(key), 'Enter a valid API key.')
        keys.set(model, key)
      }
      return
    }
    case '/oauth': {
      requireThat(
        !active && !opening && session?.workday && data.tenant === tenant && (await ready(page)),
        'Connect the tenant before adding Workday OAuth.',
      )
      requireThat(typeof data.token === 'string' && /^[!-~]{0,12000}$/.test(data.token), 'Invalid access token.')
      session.workday.oauth(data.token)
      return
    }
    case '/rubric':
    case '/regrade': {
      const { task, judge } = data
      requireThat(
        !opening && !active && data.tenant === tenant && session?.workday && judge,
        'Connect the original tenant and evaluator first.',
      )
      requireThat(typeof task === 'string' && task.trim() && task.length <= 2000, 'Missing original task.')
      opening = true
      try {
        if (path === '/rubric') {
          const { plan, charges } = await prepare(tenant, task, providers(data), session.workday)
          pendingCosts.set(plan?.id ?? Symbol(), charges)
          requireThat(plan, 'Could not freeze the rubric. Check evaluator access. The task did not run.')
          return { plan }
        }
        const signal = AbortSignal.timeout(120000)
        const evidence = await replayEvidence(data, session.workday, signal)
        requireThat(typeof data.result === 'string', 'Missing archived response. Refresh the gym.')
        const run = { task, result: data.result }
        await assess(run, assessment(data), null, evidence.read, evidence, signal)
        pendingCosts.delete(data.plan.id)
        return { evaluation: run.evaluation }
      } finally {
        opening = false
      }
    }
    case '/start/9': {
      // Never silently give an older tab more authority than its controls advertise.
      requireThat(
        !data.practice && !Object.hasOwn(data, 'explore'),
        'Refresh the gym before starting a task. Agents can now save changes in GMS.',
      )
      requireThat(!opening && !active, 'Wait for the current session.')
      requireThat(data.tenant === tenant, 'The connected tenant changed. Check it before running this task.')
      requireThat(data.apiWrites === true, 'Refresh the gym before starting. Agents can now save through Workday APIs.')
      requireThat((await ready(page)) && page === session?.page && !opening, 'Connect Workday first.')
      const id = start(
        data,
        page,
        keys.get(data.model),
        session.workday,
        checkpoint,
        () => freshHome(session),
        assessment(data),
      )
      if (data.judge) pendingCosts.delete(data.plan.id)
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
  if (!page || page.isClosed() || (!loginPage(page.url()) && !(await ready(page)))) return
  // This masked preview never enters recorded steps or provider inputs.
  return page.screenshot({
    type: 'jpeg',
    quality: 68,
    timeout: 3000,
    caret: 'hide',
    mask: [page.locator('input[type=password],input[autocomplete=one-time-code],input[autocomplete=current-password]')],
    maskColor: '#e8ecf0',
  })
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
      return send(res, 'image/png', readFileSync(root + path))
    }
    if (req.method !== 'POST') return res.writeHead(405).end()
    requireThat(req.headers['content-type'] === 'application/json', 'Expected JSON.')
    let body = ''
    for await (const chunk of req.setEncoding('utf8')) {
      body += chunk
      requireThat(body.length < (['/start/9', '/regrade'].includes(path) ? 262144 : 16384), 'Request too long.')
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
