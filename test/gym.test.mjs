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
function query(name, id) {
  const input = { source: 'Organizations', page: 1, code: 'return total' }
  const call = { type: 'function_call', name: 'workday_code', id, arguments: input }
  if (name === 'claude') return { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: call.name, id, input }] }
  if (name === 'gemini') return { id: 'int' + id, steps: [call] }
  return {
    id: 'resp' + id,
    object: 'response',
    status: 'completed',
    output: [{ ...call, arguments: JSON.stringify(input), call_id: 'call' + id, status: 'completed' }],
  }
}
let sharedPrompt
for (const [name, agent] of Object.entries(agents))
  test(name + ' forces the same opening query, acts in Chrome, queries again and resumes', async (t) => {
    const [click, final] = replies[name]
    const again = structuredClone(click)
    if (name === 'openai') {
      again.id = 'resp3'
      again.output[0].id = 'cu2'
      again.output[0].call_id = 'c2'
      again.output[0].pending_safety_checks[0].id = 'check2'
    }
    if (name === 'claude') again.content.forEach((b) => (b.id += 'again'))
    if (name === 'gemini') {
      again.id = 'int3'
      again.steps[0].id = 'c2'
    }
    const sequence = [query(name, 'fc1'), click, query(name, 'fc2'), again, final]
    const requests = [],
      usage = [],
      events = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      requests.push(JSON.parse(init.body))
      return Response.json({
        ...sequence[requests.length - 1],
        usage: { input_tokens: requests.length, output_tokens: 23 },
      })
    })
    const env = {
      task: 'Find a cost center.',
      checked: false,
      code: async (args) => {
        assert.equal(args.code, 'return total')
        events.push('query')
        env.checked = true
        return '{"value":98765}'
      },
      usage: (u) => usage.push(u.input_tokens),
      signal: new AbortController().signal,
      png: () => Buffer.from(events.length ? 'after' : 'before'),
      url: () => 'https://impl.workday.com/example_dpt1/d/home.htmld',
      observe: async () => {},
      approve: async () => events.push('approved'),
      act: async (a) => events.push(a),
    }
    assert.equal(await agent(env, 'test-fixture'), 'Done')
    assert.equal(requests.length, 5)
    assert.deepEqual(usage, [1, 2, 3, 4, 5])
    const choice = (req) => req.tool_choice ?? req.generation_config?.tool_choice
    if (name === 'claude') {
      assert.equal(choice(requests[0]), undefined)
      assert(requests[0].tools.some((t) => t.name === 'workday_code'))
      for (const req of requests) assert.deepEqual(req.tools, requests[0].tools)
      assert(requests[1].tools.some((t) => t.type?.startsWith('computer_toolset')))
    } else assert(JSON.stringify(choice(requests[0])).includes('workday_code'))
    for (const req of requests.slice(1)) {
      assert.equal(choice(req), undefined)
      assert(req.tools.some((t) => t.name === 'workday_code'))
    }
    for (const i of [1, 3]) assert(JSON.stringify(requests[i]).includes('98765'))
    assert.deepEqual(
      events.filter((e) => e !== 'approved' && e.type !== 'screenshot').map((e) => e.type ?? e),
      ['query', 'click', 'query', 'click'],
    )
    events.shift()
    assert.equal(requests[0].model, models[name].id)
    const prompt = requests[0].messages?.[0].content[0] ?? requests[0].input[0].content?.[0] ?? requests[0].input[0]
    sharedPrompt ??= prompt.text
    assert.equal(prompt.text, sharedPrompt)
    assert.match(prompt.text, /First write JavaScript with workday_code/)
    assert(prompt.text.endsWith(env.task))
    assert.doesNotMatch(prompt.text, /read.only|branding|hex code/i)
    assert(JSON.stringify(requests[2]).includes(Buffer.from('after').toString('base64')))
    if (name !== 'claude') assert.equal(events.shift(), 'approved')
    const [{ type, x, y }] = events
    assert.deepEqual([type, x, y], ['click', 640, 400])
    if (name === 'gemini') assert(JSON.parse(requests[2].input[0].result[0].text).safety_acknowledgement)
    if (name === 'openai') assert.equal(requests[2].input.at(-1).acknowledged_safety_checks[0].id, 'check1')
    if (name === 'claude') assert(requests[2].messages.at(-1).content.every((c) => c.toolset_name === 'computer'))
  })
test('Opus can recover from an early answer without getting Chrome before a valid query', async (t) => {
  const requests = []
  const sequence = [
    replies.claude[1],
    replies.claude[0],
    query('claude', 'first'),
    query('claude', 'retry'),
    replies.claude[1],
  ]
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json(sequence.shift())
  })
  let calls = 0
  const env = {
    task: 'Check the active theme.',
    signal: new AbortController().signal,
    png: () => Buffer.alloc(0),
    code: async () => {
      env.checked = ++calls === 2
      return env.checked ? '{"value":1}' : '{"error":"invalid"}'
    },
  }
  assert.equal(await agents.claude(env, 'fixture'), 'Done')
  assert.equal(requests.length, 5)
  assert(requests[2].messages.at(-1).content.every((r) => r.is_error))
  for (const req of requests) assert.deepEqual(req.tools, requests[0].tools)
  assert(requests.every((r) => !r.tool_choice))
})
for (const name of ['gemini', 'claude'])
  test(name + ' records unsupported tool calls and returns control to the model', async (t) => {
    const [click, done] = replies[name]
    const bad = structuredClone(click)
    const calls = bad.steps ?? bad.content
    calls.length = 1
    calls[0].name = 'unknown_action'
    calls[0].id = 'skipped'
    delete calls[0].arguments?.safety_decision
    const sequence = [query(name, 'opening'), bad, click, done]
    const requests = [],
      events = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      requests.push(JSON.parse(init.body))
      return Response.json(sequence.shift())
    })
    const env = {
      task: 'A new task',
      signal: new AbortController().signal,
      png: () => Buffer.alloc(0),
      url: () => '',
      approve() {},
      code: async () => {
        env.checked = true
        return '{"value":12}'
      },
      skip: async (message) => events.push(message),
      act: async (a) => events.push(a.type),
    }
    assert.equal(await agents[name](env, 'fixture'), 'Done')
    assert.match(events[0], /Skipped unknown_action/)
    assert.equal(events[1], 'click')
    assert.match(JSON.stringify(requests[2]), /Skipped unknown_action/)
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

for (const name of Object.keys(agents)) {
  test(name + ' cancels queued input after a focus miss and resumes on the next response', async (t) => {
    const [click, done] = replies[name]
    const type = structuredClone(click)
    if (name === 'openai') {
      type.id = 'respType'
      Object.assign(type.output[0], {
        id: 'inputType',
        call_id: 'type1',
        actions: [
          { type: 'type', text: 'query' },
          { type: 'keypress', keys: ['Enter'] },
        ],
      })
    }
    if (name === 'gemini')
      Object.assign(type.steps[0], { name: 'type', arguments: { text: 'query', press_enter: true } })
    if (name === 'claude') {
      Object.assign(type.content[0], { name: 'type', input: { text: 'query' } })
      Object.assign(type.content[1], { name: 'key', input: { key: 'Return' } })
    }
    const sequence = [query(name, 'first'), type, click, done]
    const requests = [],
      events = []
    t.mock.method(globalThis, 'fetch', async (_, init) => {
      requests.push(JSON.parse(init.body))
      return Response.json(sequence.shift())
    })
    const env = {
      task: 'Search',
      signal: new AbortController().signal,
      png: () => Buffer.alloc(0),
      url: () => '',
      approve() {},
      observe() {},
      code() {
        env.checked = true
        return '{"value":1}'
      },
      act({ type }) {
        events.push(type)
        if (type === 'type') return { error: 'Typing skipped' }
      },
    }
    assert.equal(await agents[name](env, 'fixture'), 'Done')
    assert.deepEqual(
      events.filter((type) => type !== 'screenshot'),
      ['type', 'click'],
    )
    if (name !== 'openai') assert.match(JSON.stringify(requests[2]), /Typing skipped/)
  })
}
