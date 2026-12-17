// One task, one browser and one agent per run. Only this file drives the page.
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { tenant, capture, describe, perform, requireThat, GymError, ready } from './browser.mjs'
import { agents, models, providerError } from './agents.mjs'
import { recordUsage } from './meter.mjs'
import { openWorkday } from './workday.mjs'

export const root = process.env.GYM_DATA || mkdtempSync(tmpdir() + '/mando-gym-')
mkdirSync(root, { recursive: true, mode: 0o700 })
export const runs = []
export const needsBaseline = () => runs.some((r) => r.steps.length)
// The same step object drives live progress and the saved browser replay.
function append(r, step) {
  const m = r.meter
  if (m?.responses > m?.missing) step.spend = m.usd
  if (m?.missing) step.partial = true
  r.steps.push(step)
}
export let active = null
export function decide(id, token, stop) {
  requireThat(active?.r.id === id, 'This run is no longer active.')
  if (stop) return active.control.abort()
  requireThat(active.resume && token === active.r.pending?.token, 'This approval expired.')
  active.resume()
}
export function start({ task, model, baseline }, page, key, read) {
  requireThat(!active, 'A run is already in progress.')
  requireThat(typeof task === 'string' && task.trim() && task.length <= 2000, 'Enter a task.')
  requireThat(typeof model === 'string' && Object.hasOwn(agents, model) && key, 'Connect the selected provider first.')
  requireThat(page, 'Connect Workday first.')
  requireThat(!needsBaseline() || baseline === true, 'Restore and check the GMS starting state before another run.')
  requireThat(typeof read === 'function', 'Reconnect Workday to start a tenant query.')
  const r = {
    id: randomUUID(),
    start: Date.now(),
    task: task.trim(),
    model,
    tenant,
    version: models[model].id,
    baseline: !!baseline,
    steps: [],
  }
  runs.unshift(r)

  active = { r, control: new AbortController() }
  run(r, page, key, active, read).catch(() => {
    active = null
    console.error('Unable to save the run. Check disk space and permissions.')
  })
  return r.id
}
async function run(r, page, key, session, read) {
  const { signal } = session.control
  const budget = 340
  const timeout = setTimeout(() => session.control.abort('limit'), 20 * 60 * 1000)
  let screen,
    mcp,
    checked = false
  const requireQuery = () =>
    requireThat(checked, 'The model skipped the required Workday query. No browser actions were taken.')
  async function grab() {
    // Workday can route between tenant views during a capture. Retry the observation only.
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      try {
        return await capture(page)
      } catch (e) {
        if (attempt >= 2 || page.isClosed() || !(await ready(page))) throw e
        await sleep(400)
      }
    }
  }
  function frame(png, n) {
    screen = png
    writeFileSync(root + '/' + r.id + '-' + n + '.png', png, { mode: 0o600 })
    r.frame = n
  }
  async function observe() {
    signal.throwIfAborted()
    const img = await grab()
    if (!screen || !screen.equals(img)) {
      if (screen) append(r, { action: 'Screen updated', at: Date.now(), type: 'observe' })
      frame(img, r.steps.length)
    }
    return screen
  }
  // Bind each approval to both the requested action and the screen the reviewer saw.
  async function approve(action, where, refreshed = false) {
    signal.throwIfAborted()
    const before = await observe()
    r.pending = { action, where, refreshed, token: randomUUID() }
    await new Promise((resolve, reject) => {
      const cancel = () => reject(new GymError('Stopped'))
      session.resume = () => {
        signal.removeEventListener('abort', cancel)
        resolve()
      }
      signal.addEventListener('abort', cancel, { once: true })
    })
    delete session.resume
    delete r.pending
    // Discard the original approval if a Workday widget repainted in the meantime.
    if (!before.equals(await observe())) {
      requireThat(r.steps.length < budget, 'Screen kept changing. No action taken.')
      return approve(action, where, true)
    }
  }
  async function skip(action) {
    requireQuery()
    signal.throwIfAborted()
    requireThat(r.steps.length < budget, 'Step limit reached.')
    const img = await grab()
    append(r, { type: 'blocked', action, at: Date.now() })
    frame(img, r.steps.length)
    return img
  }
  // Every adapter enters here before a mouse or keyboard action reaches Chrome.
  async function act(a) {
    requireQuery()
    signal.throwIfAborted()
    requireThat(r.steps.length < budget, 'Step limit reached.')
    requireThat(await ready(page), 'Session ended or left the selected tenant.')
    // Back and Forward are navigation requests, never undo or a replay of an input.
    const combo = a.type === 'keypress' && Array.isArray(a.keys) ? a.keys.join('+').toLowerCase() : ''
    const history =
      a.type === 'click' && !a.keys?.length && ['back', 'forward'].includes(a.button)
        ? a.button
        : /^(alt\+(left|arrowleft)|(cmd|meta|super)\+\[)$/.test(combo)
          ? 'back'
          : /^(alt\+(right|arrowright)|(cmd|meta|super)\+\])$/.test(combo)
            ? 'forward'
            : null
    const target = () => (history ? { action: 'Browser ' + history } : describe(page, a))
    let info
    try {
      info = await target()
    } catch (error) {
      // A lookup can move focus between actions. Let the agent recover without typing elsewhere.
      if (!(error instanceof GymError) || error.message !== 'The model tried to type outside a text field.') throw error
      return skip('Typing skipped · no text field focused')
    }
    const ask = info.ask
    if (ask) {
      await approve(info.action, info.where)
      requireThat(JSON.stringify(info) === JSON.stringify(await target()), 'Target changed during review.')
    }
    signal.throwIfAborted()
    requireThat(await ready(page), 'Session ended or left the selected tenant.')
    const step = {
      at: Date.now(),
      type: history ? 'history' : a.type,
      action: info.action,
      where: info.where,
      approved: ask,
      uncertain: true,
    }
    append(r, step)

    if (history) {
      const method = history === 'back' ? 'goBack' : 'goForward'
      await page[method]({ waitUntil: 'domcontentloaded', timeout: 15000 })
    } else await perform(page, a)
    await sleep(650)
    const img = await grab()
    delete step.uncertain
    frame(img, r.steps.length)
    return img
  }
  try {
    await observe()
    mcp = await openWorkday(read, signal)
    const env = {
      get checked() {
        return checked
      },
      code: async (args) => {
        signal.throwIfAborted()
        requireThat(r.steps.length < budget, 'Step limit reached.')
        requireThat(await ready(page), 'Session ended or left the selected tenant.')
        const source = typeof args?.source === 'string' ? ' · ' + args.source.slice(0, 60).replaceAll('_', ' ') : ''
        const code = typeof args?.code === 'string' ? args.code.slice(0, 2500) : ''
        r.querying = { action: 'Querying' + source, code }
        const result = await mcp.call(args)
        delete r.querying
        signal.throwIfAborted()
        requireThat(await ready(page), 'Session ended or left the selected tenant.')
        checked ||= Object.hasOwn(result, 'value') || result.unavailable === true
        const output = JSON.stringify(result)
        append(r, {
          type: 'code',
          at: Date.now(),
          action: (result.error ? 'Query failed' : 'Query') + source,
          code,
          output,
        })
        frame(screen, r.steps.length)
        requireThat(checked || r.steps.length < 3, 'The model could not write a valid tenant query in three attempts.')
        return output
      },
      usage: (usage) => recordUsage(r, usage),
      task: r.task,
      turns: 100,
      signal,
      act,
      skip,
      observe,
      approve,
      png: () => screen,
      url: () => page.url().split(/[?#]/)[0],
    }
    const result = await agents[r.model](env, key)
    requireQuery()
    r.result = result
    requireThat(r.result, 'The model returned no final answer.')
    await observe()
  } catch (e) {
    if (signal.aborted) r.error = signal.reason === 'limit' ? 'Time limit reached.' : 'Stopped by reviewer.'
    else if (e instanceof GymError) r.error = e.message
    else if (e.status) r.error = providerError(e.status)
    else if (e.name === 'TimeoutError') r.error = 'Request timed out. Check the browser before retrying.'
    else if (screen) {
      const place = String(e.stack || '').match(/\b(agents|browser|gym)\.mjs(?:\?v=\d+)?:(\d+)/)
      const source = place ? ' (' + place[1] + ' line ' + place[2] + ')' : ''
      r.error = 'Agent or browser connection failed' + source + '. Check the last step before retrying.'
    } else r.error = 'Could not start the browser. Check Chrome and your sign-in.'
  } finally {
    clearTimeout(timeout)
    await mcp?.close()
    delete r.querying
    delete r.pending
    r.end = Date.now()
    active = null
  }
}
