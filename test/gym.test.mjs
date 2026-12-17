import { setTenant } from '../browser.mjs'
setTenant('example_dpt1')
// No keys, tenant access, network, or browser required.
import test from 'node:test'
import assert from 'node:assert/strict'
import { agents, models, gemActions } from '../agents.mjs'
import { returnHome, inTenant, login, chord, point, describe, ready } from '../browser.mjs'

test('GMS only, no login or other tenant captures', async () => {
  const url = 'https://wd2-impl.workday.com/example_dpt1/d/home.htmld'
  assert(inTenant(url))
  for (const s of [
    login,
    url.replace('dpt1', 'other'),
    url.replace('-impl', ''),
    url.replace('.com/', '.com.invalid/'),
    url.replace('https', 'http'),
  ])
    assert(!inTenant(s))
  assert.equal(
    await ready({ url: () => url, isClosed: () => false, frames: () => [{ locator: () => ({ count: () => 1 }) }] }),
    false,
  )
})
test('Constrained keys, coordinates, and browser actions', () => {
  assert.throws(() => point({ x: 1280, y: 0 }))
  assert.throws(() => gemActions('click', { x: 1000, y: 999 }))
  assert.throws(() => gemActions('navigate', { url: 'https://example.org' }))
  assert.throws(() => chord(['Control', 'v']))
  assert.throws(() => chord(['Alt', 'Tab']))
  assert.equal(chord(['CTRL', 'A']), process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
  assert.equal(chord(['Return']), 'Enter')
})
test('ordinary configuration actions run directly and sensitive actions pause', async () => {
  const click = { type: 'click', x: 20, y: 30 }
  const target = (label) => ({ evaluate: () => ({ label }) })
  for (const label of ['Configure', '⋮', 'Branding Rules', 'View Branding Rule', 'Apply', 'Save', 'Done', 'OK', '']) {
    assert.equal((await describe(target(label), click)).ask, false)
  }
  for (const label of ['Delete', 'Send for approval', 'Rescind']) {
    assert((await describe(target(label), click)).ask)
    assert((await describe(target(label), { type: 'keypress', keys: ['Enter'] })).ask)
  }
  await assert.rejects(describe({ evaluate: () => ({ sensitive: true }) }, click))
})

const result = { type: 'text', text: 'Done' }
const replies = {
  gemini: [
    {
      id: 'int1',
      steps: [
        {
          type: 'function_call',
          id: 'c1',
          name: 'click',
          arguments: {
            x: 500,
            y: 500,
            safety_decision: { decision: 'require_confirmation', explanation: 'Check target' },
          },
        },
      ],
    },
    { id: 'int2', steps: [{ type: 'model_output', content: [result] }] },
  ],
  claude: [
    {
      stop_reason: 'tool_use',
      content: [
        { type: 'tool_use', toolset_name: 'computer', id: 'c1', name: 'left_click', input: { coordinate: [640, 400] } },
        { type: 'tool_use', toolset_name: 'computer', id: 'c2', name: 'screenshot', input: {} },
      ],
    },
    { stop_reason: 'end_turn', content: [result] },
  ],
  openai: [
    {
      id: 'resp1',
      object: 'response',
      status: 'completed',
      output: [
        {
          type: 'computer_call',
          id: 'cu1',
          status: 'completed',
          call_id: 'c1',
          actions: [{ type: 'click', x: 640, y: 400, button: 'left' }],
          pending_safety_checks: [{ id: 'check1', code: 'sensitive_domain', message: 'Check target' }],
        },
      ],
    },
    {
      id: 'resp2',
      object: 'response',
      status: 'completed',
      output: [
        {
          type: 'message',
          id: 'msg1',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'Done', annotations: [] }],
        },
      ],
    },
  ],
}
for (const [name, agent] of Object.entries(agents))
  test(name + ' maps a click and sends the next observation', async (t) => {
    const requests = [],
      usage = [],
      events = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      requests.push(JSON.parse(init.body))
      return Response.json({
        ...replies[name][requests.length - 1],
        usage: { input_tokens: requests.length, output_tokens: 23 },
      })
    })
    const env = {
      task: 'Find a cost center.',
      usage: (u) => usage.push(u.input_tokens),
      signal: new AbortController().signal,
      png: () => Buffer.from(events.length ? 'after' : 'before'),
      url: () => 'https://impl.workday.com/example_dpt1/d/home.htmld',
      observe: async () => {},
      approve: async () => events.push('approved'),
      act: async (a) => events.push(a),
    }
    assert.equal(await agent(env, 'test-fixture'), 'Done')
    assert.equal(requests.length, 2)
    assert.deepEqual(usage, [1, 2])
    assert.equal(requests[0].model, models[name].id)
    const prompt = requests[0].messages?.[0].content[0] ?? requests[0].input[0].content?.[0] ?? requests[0].input[0]
    assert(prompt.text.endsWith(env.task))
    assert.doesNotMatch(prompt.text, /read.only|branding|hex code/i)
    assert(JSON.stringify(requests[1]).includes(Buffer.from('after').toString('base64')))
    if (name !== 'claude') assert.equal(events.shift(), 'approved')
    const [{ type, x, y }] = events
    assert.deepEqual([type, x, y], ['click', 640, 400])
    if (name === 'gemini') assert(JSON.parse(requests[1].input[0].result[0].text).safety_acknowledgement)
    if (name === 'openai') assert.equal(requests[1].input.at(-1).acknowledged_safety_checks[0].id, 'check1')
    if (name === 'claude') assert(requests[1].messages.at(-1).content.every((c) => c.toolset_name === 'computer'))
  })
test('Gemini blocked action never reaches the driver', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      steps: [
        { type: 'function_call', name: 'click', arguments: { x: 2, y: 2, safety_decision: { decision: 'blocked' } } },
      ],
    }),
  )
  await assert.rejects(
    agents.gemini(
      {
        task: 'Test',
        png: () => Buffer.alloc(0),
        url: () => '',
        signal: new AbortController().signal,
        act: () => assert.fail(),
      },
      'test-fixture',
    ),
    /blocked/,
  )
})
test('Google limits are classified without returning provider details or sending actions', async (t) => {
  const env = {
    task: 'Test',
    png: () => Buffer.alloc(0),
    signal: new AbortController().signal,
    act: () => assert.fail(),
  }
  let message = 'Quota exceeded private-project-name, limit: 0'
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { message, details: [{ retryDelay: '4.2s' }] } }, { status: 429 }),
  )
  await assert.rejects(
    agents.gemini(env, 'test-fixture'),
    (e) => e.message.includes('zero quota') && !e.message.includes('private-project-name'),
  )
  message = 'Per minute request limit'
  await assert.rejects(agents.gemini(env, 'test-fixture'), /Retry in 5 seconds/)
})

test('Home reuses the GMS origin and never carries query parameters or another tenant', async () => {
  const visits = []
  const page = {
    url: () => 'https://wd2-impl.workday.com/example_dpt1/d/task.htmld?search=sample',
    isClosed: () => false,
    frames: () => [],
    evaluate: async () => true,
    goto: async (url) => visits.push(url),
    bringToFront: async () => {},
  }
  await returnHome(page)
  assert.deepEqual(visits, ['https://wd2-impl.workday.com/example_dpt1/d/home.htmld'])
  await assert.rejects(returnHome({ ...page, url: () => login }))
  await assert.rejects(returnHome({ ...page, url: () => 'https://wd2-impl.workday.com/other/d/home.htmld' }))
  assert.equal(visits.length, 1)
})

for (const name of ['gemini', 'claude'])
  test(name + ' stops at its turn limit and counts the last response', async (t) => {
    const meter = []
    const send = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ ...replies[name][0], usage: { input_tokens: 7 } }),
    )
    const env = {
      task: 'Read settings',
      turns: 1,
      signal: new AbortController().signal,
      png: () => Buffer.alloc(0),
      url: () => '',
      act() {},
      approve() {},
      usage: (u) => meter.push(u.input_tokens),
    }
    await assert.rejects(agents[name](env, 'test-fixture'), /turn limit/)
    assert.equal(send.mock.callCount(), 1)
    assert.deepEqual(meter, [7])
  })
