// One task, one browser and one agent per run. Only this file drives the page.
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { tenant, inTenant, capture, describe, perform, requireThat, GymError, ready } from './browser.mjs'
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
export function start({ task, model, baseline }, page, key, workday) {
  requireThat(!active, 'A run is already in progress.')
  requireThat(typeof task === 'string' && task.trim() && task.length <= 2000, 'Enter a task.')
  requireThat(typeof model === 'string' && Object.hasOwn(agents, model) && key, 'Connect the selected provider first.')
  requireThat(page, 'Connect Workday first.')
  requireThat(!needsBaseline() || baseline === true, 'Restore and check the GMS starting state before another run.')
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
  run(r, page, key, active, workday).catch(() => {
    active = null
    console.error('Unable to save the run. Check disk space and permissions.')
  })
  return r.id
}
async function run(r, page, key, session, workday) {
  const { signal } = session.control
  let screen, mcp, calls
  const unverified = 'Unverified API write. It may have taken effect. Check Workday before retrying.'
  const hooks = {
    async authorize({ service, operation, options, review }) {
      if (review) await approve(service + '.' + operation + ' · ' + JSON.stringify(options))
      signal.throwIfAborted()
      requireThat(await ready(page), 'Session ended or left the selected tenant.')
    },
    update(trace) {
      calls = trace
      if (r.querying)
        r.querying.action = (trace.at(-1).kind === 'write' ? 'API write · ' : 'API read · ') + trace.at(-1).operation
    },
  }
  async function grab() {
    // Workday can route between tenant views during a capture. Retry the observation only.
    const deadline = Date.now() + 6000
    for (;;) {
      signal.throwIfAborted()
      try {
        return await capture(page)
      } catch (e) {
        if (page.isClosed() || !inTenant(page.url()) || Date.now() >= deadline) throw e
        await sleep(400, undefined, { signal })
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
    signal.throwIfAborted()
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
    signal.throwIfAborted()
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
      return approve(action, where, true)
    }
  }
  async function skip(action) {
    signal.throwIfAborted()
    const img = await grab()
    signal.throwIfAborted()
    append(r, { type: 'blocked', action, at: Date.now() })
    frame(img, r.steps.length)
    return { error: action }
  }
  // Every adapter enters here before a mouse or keyboard action reaches Chrome.
  async function act(a) {
    signal.throwIfAborted()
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
    requireThat(await ready(page), 'Session ended or left the selected tenant.')
    signal.throwIfAborted()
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
    } else await perform(page, a, signal)
    const img = await grab()
    frame(img, r.steps.length)
    delete step.uncertain
  }
  try {
    await observe()
    const env = {
      code: async (args) => {
        signal.throwIfAborted()
        requireThat(await ready(page), 'Session ended or left the selected tenant.')
        signal.throwIfAborted()
        const code = typeof args?.code === 'string' ? args.code : ''
        r.querying = { action: 'Running JavaScript', code }
        mcp ??= await openWorkday(workday, signal, hooks)
        calls = []
        let result
        try {
          result = await mcp.call({ code })
        } finally {
          delete r.querying
          // Preserve the request even when a stop, disconnect or script error follows a save.
          if (result || calls.length) {
            const writes = calls.filter((c) => c.kind === 'write')
            const label = calls.map((c) => c.operation).join(', ') || 'JavaScript'
            for (const write of writes) if (write.status === 'pending') write.status = 'unverified'
            const statuses = new Set(writes.map((c) => c.status))
            const uncertain = statuses.has('unverified')
            const prefix = uncertain
              ? 'Unverified write'
              : statuses.size > 1
                ? 'Mixed write results'
                : statuses.has('confirmed')
                  ? 'Write confirmed'
                  : writes.length
                    ? 'Write rejected'
                    : result?.error
                      ? 'Failed'
                      : ''
            append(r, {
              type: 'code',
              at: Date.now(),
              action: prefix ? prefix + ' · ' + label : label,
              apiCalls: calls.length,
              apiWrites: writes.length,
              code,
              output: JSON.stringify(result || { error: 'Script interrupted', calls }),
            })
            frame(screen, r.steps.length)
            if (uncertain) session.control.abort(unverified)
          }
        }
        signal.throwIfAborted()
        requireThat(await ready(page), 'Session ended or left the selected tenant.')
        return r.steps.at(-1).output
      },
      usage: (usage) => recordUsage(r, usage),
      task: r.task,
      signal,
      act,
      skip,
      observe,
      approve,
      png: () => screen,
      url: () => page.url().split(/[?#]/)[0],
    }
    const result = await agents[r.model](env, key)
    r.result = result
    requireThat(r.result, 'The model returned no final answer.')
    await observe()
  } catch (e) {
    if (signal.reason === unverified || calls?.some((c) => c.status === 'unverified')) r.error = unverified
    else if (signal.aborted) r.error = 'Stopped by reviewer.'
    else if (r.steps.at(-1)?.uncertain)
      r.error = 'Could not verify the last action in Chrome. It may have taken effect. Check Workday before retrying.'
    else if (e instanceof GymError) r.error = e.message
    else if (e.status) r.error = providerError(e.status)
    else if (e.name === 'TimeoutError') r.error = 'Request timed out. Check the browser before retrying.'
    else if (screen) r.error = 'The browser or provider stopped responding. Check the last recorded step.'
    else r.error = 'Could not start the browser. Check Chrome and your sign-in.'
  } finally {
    await mcp?.close()
    delete r.querying
    delete r.pending
    r.end = Date.now()
    active = null
  }
}
