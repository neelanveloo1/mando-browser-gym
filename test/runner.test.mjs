import { setTenant } from '../browser.mjs'
setTenant('example_dpt1')
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { agents } from '../agents.mjs'

const dir = mkdtempSync(join(tmpdir(), 'mando-gym-test-'))
process.env.GYM_DATA = dir
after(() => rmSync(dir, { recursive: true, force: true }))
const gym = await import('../gym.mjs')

test('missed input is inert, a changed frame requires fresh consent, and Back executes once', async (t) => {
  let view = 'condition',
    count = 0,
    clicks = 0
  const page = {
    isClosed: () => false,
    frames: () => [],
    url: () => 'https://wd2-impl.workday.com/example_dpt1/d/' + view + '.htmld',
    evaluate: (_, point) => (point === undefined ? true : { editable: false, label: 'Remove' }),
    mouse: { click: async () => clicks++ },
    screenshot: async () => Buffer.from(view),
    goBack: async () => {
      count++
      view = 'process'
    },
  }
  t.mock.method(agents, 'openai', async (env) => {
    await assert.rejects(env.act({ type: 'click', x: 1, y: 1 }), /required Workday query/)
    assert.equal(env.checked, false)
    await env.code({ source: 'Tenant', page: 1, code: 'return missingVariable' })
    await assert.rejects(env.act({ type: 'click', x: 1, y: 1 }), /required Workday query/)
    assert.equal(env.checked, false)
    await env.code({ source: 'Tenant', page: 1, code: 'return total' })
    assert.equal(env.checked, true)
    const skipped = await env.act({ type: 'type', text: 'ignored text' })
    assert.match(skipped.error, /Typing skipped/)
    await env.act({ type: 'click', x: 4, y: 10 })
    await env.act({ type: 'click', button: 'back' })
    return 'done'
  })
  const task = { task: 'inspect', model: 'openai', code: false }
  assert.throws(() => gym.start(task, page, 'fixture'), /Reconnect Workday/)
  const id = gym.start(task, page, 'fixture', async () => ({ records: [], pages: 1, total: 5 }))
  const [r] = gym.runs
  async function until(ok) {
    for (let n = 0; n < 300 && !ok(); n++) await wait(10)
    assert(ok())
  }
  await until(() => r.pending)
  assert.equal(r.steps[0].type, 'code')
  assert(JSON.parse(r.steps[0].output).error)
  assert.equal(JSON.parse(r.steps[1].output).value, 5)
  assert.equal(r.steps[2].type, 'blocked')
  assert(!JSON.stringify(r).includes('ignored text'))
  const stale = r.pending.token
  page.screenshot = async () => Buffer.from('redrawn ' + view)
  gym.decide(id, stale)
  await until(() => r.pending?.refreshed)
  assert.throws(() => gym.decide(id, stale), /expired/)
  assert.equal(count, 0)
  assert.equal(clicks, 0)
  gym.decide(id, r.pending.token)
  await until(() => r.end)
  assert.equal(count, 1)
  assert.equal(clicks, 1)
  assert.equal(r.result, 'done')
  assert.equal(r.steps.at(-1).type, 'history')
  assert(gym.needsBaseline())
  assert.throws(() => gym.start({ task: 'again', model: 'openai' }, page, 'fixture'), /starting state/)
})

for (const phase of ['approval capture', 'final readiness check', 'step limit']) {
  test('no dispatch after ' + phase, { timeout: 4000 }, async (t) => {
    let checking = false,
      clicks = 0
    const stop = () => gym.decide(gym.active.r.id, null, true)
    const page = {
      isClosed: () => false,
      frames: () => [],
      url: () => 'https://impl.workday.com/example_dpt1/d/home.htmld',
      screenshot() {
        if (checking && phase === 'approval capture') stop()
        return Buffer.from('page')
      },
      evaluate(_, point) {
        if (point) {
          checking = true
          return { label: 'Settings' }
        }
        if (checking && phase === 'final readiness check') stop()
        return true
      },
      mouse: { click: () => clicks++ },
    }
    t.mock.method(agents, 'openai', async (env) => {
      await env.code({ source: 'Tenant', page: 1, code: 'return total' })
      if (phase === 'approval capture') {
        checking = true
        await env.approve('Review')
      }
      if (phase === 'step limit') gym.active.r.steps.length = 340
      await env.act({ type: 'click', x: 10, y: 12 })
    })
    gym.start({ task: 'Inspect', model: 'openai', baseline: true }, page, 'fixture', async () => ({ total: 1 }))
    while (gym.active) await wait(10, undefined, { signal: t.signal })
    const [run] = gym.runs
    assert.equal(clicks, 0)
    assert.equal(run.pending, undefined)
    assert.equal(run.error, phase === 'step limit' ? 'Step limit reached.' : 'Stopped by reviewer.')
  })
}
