import { setTenant, GymError } from '../browser.mjs'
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
  assert.deepEqual(gemActions('go_back'), [{ type: 'click', button: 'back' }])
  assert.deepEqual(gemActions('go_forward'), [{ type: 'click', button: 'forward' }])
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
function query(name, id, code = 'return (await workday.call("Get_Organizations")).total') {
  const input = { code }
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
const sharedPrompt = new Map()
for (const reset of [false, true])
  for (const [name, agent] of Object.entries(agents))
    for (const version of Object.keys(models[name].versions))
      test(
        version +
          (reset ? ' with reset' : '') +
          ' can query, act in Chrome, query again and resume without any forced tool',
        async (t) => {
          const [click, final] = replies[name]
          const again = structuredClone(click)
          if (name === 'openai') {
            again.id = 'resp3'
            again.output[0].id = 'cu2'
            again.output[0].call_id = 'c2'
            again.output[0].pending_safety_checks[0].id = 'check2'
          }
          if (name === 'claude')
            again.content.forEach((b) => {
              b.id += 'again'
            })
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
            reset,
            version,
            task: 'Find a cost center.',
            code: async (args) => {
              assert.match(args.code, /workday.call/)
              events.push('query')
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
          for (const req of requests) {
            assert(req.tools.some((t) => t.type?.startsWith('computer')))
            assert.equal(choice(req), undefined)
            if (name === 'claude') assert.deepEqual(req.cache_control, { type: 'ephemeral' })
            assert(req.tools.some((t) => t.name === 'workday_code'))
          }
          for (const i of [1, 3]) assert(JSON.stringify(requests[i]).includes('98765'))
          assert.deepEqual(
            events.filter((e) => e !== 'approved' && e.type !== 'screenshot').map((e) => e.type ?? e),
            ['query', 'click', 'query', 'click'],
          )
          events.shift()
          assert(requests.every((req) => req.model === version))
          const prompt =
            requests[0].messages?.[0].content[0] ?? requests[0].input[0].content?.[0] ?? requests[0].input[0]
          if (!sharedPrompt.has(reset)) sharedPrompt.set(reset, prompt.text)
          assert.equal(prompt.text, sharedPrompt.get(reset))
          assert.match(prompt.text, /Chrome.*workday_code/)
          assert.equal(prompt.text.includes('workday.checkpoint'), reset)
          assert.doesNotMatch(prompt.text, /verify saved|report evidence/i)
          assert.doesNotMatch(
            requests[0].tools.find((t) => t.name === 'workday_code').description,
            /limit:|use chrome|job family|per run/i,
          )
          assert.doesNotMatch(prompt.text, /query first|first write|if stuck/i)
          assert(prompt.text.endsWith(env.task))
          assert.doesNotMatch(prompt.text, /read.only|branding|hex code/i)
          assert(JSON.stringify(requests[2]).includes(Buffer.from('after').toString('base64')))
          if (name !== 'claude') assert.equal(events.shift(), 'approved')
          const [{ type, x, y }] = events
          assert.deepEqual([type, x, y], ['click', 640, 400])
          if (name === 'gemini') assert(JSON.parse(requests[2].input[0].result[0].text).safety_acknowledgement)
          if (name === 'openai') assert.equal(requests[2].input.at(-1).acknowledged_safety_checks[0].id, 'check1')
          if (name === 'claude') assert(requests[2].messages.at(-1).content.every((c) => c.toolset_name === 'computer'))
        },
      )
function mockDriver() {
  return {
    task: 'Review configuration',
    signal: new AbortController().signal,
    code: () => assert.fail('Unexpected API call'),
    png: () => Buffer.from('test'),
    url: () => '',
    act() {},
    observe() {},
    approve() {},
  }
}
for (const [name, agent] of Object.entries(agents)) {
  test(name + ' can configure entirely through code and see the receipt', async (t) => {
    const script =
      'return workday.call("Put_Training_Type",{body:{Training_Type_Data:{Training_Type_Name:"Orientation"}}})'
    const seq = [query(name, 'write1', script), replies[name][1]],
      bodies = []
    t.mock.method(globalThis, 'fetch', async (_, init) => {
      bodies.push(JSON.parse(init.body))
      return Response.json(seq.shift())
    })
    const env = mockDriver()
    const scripts = []
    env.act = (action) => assert.equal(action.type, 'screenshot')
    env.code = async (arg) => {
      scripts.push(arg.code)
      return '{"value":{"saved":true,"response":"saved-by-workday"}}'
    }
    assert.equal(await agent(env, 'fixture'), 'Done')
    assert.deepEqual(scripts, [script])
    assert.match(JSON.stringify(bodies[0]), /Both can read and change the tenant/)
    assert.match(JSON.stringify(bodies[1]), /saved-by-workday/)
  })
  for (const useCode of [false, true])
    test(name + ' can start in Chrome ' + (useCode ? 'and query later' : 'without ever running code'), async (t) => {
      const [click, done] = replies[name]
      const seq = useCode ? [click, query(name, 'after'), done] : [click, done]
      const events = []
      t.mock.method(globalThis, 'fetch', async () => Response.json(seq.shift()))
      const env = mockDriver()
      env.act = (a) => events.push(a.type)
      env.code = () => {
        events.push('code')
        return '{"value":2}'
      }
      assert.equal(await agent(env, 'fixture'), 'Done')
      assert.deepEqual(
        events.filter((x) => x !== 'screenshot'),
        useCode ? ['click', 'code'] : ['click'],
      )
    })
}

test('OpenAI preserves provider and browser failures without leaking upstream content', async (t) => {
  const env = mockDriver()
  let status = 403
  t.mock.method(globalThis, 'fetch', async () =>
    status === 200
      ? Response.json(replies.openai[0])
      : Response.json(
          { error: { message: 'PRIVATE', code: status === 400 ? 'context_length_exceeded' : 'denied' } },
          { status },
        ),
  )
  await assert.rejects(agents.openai(env, 'fixture'), (e) => /403/.test(e.message) && !e.message.includes('PRIVATE'))
  status = 401
  await assert.rejects(agents.openai(env, 'fixture'), /API key.*401/)
  status = 400
  await assert.rejects(agents.openai(env, 'fixture'), /context limit/)
  status = 200
  env.act = () => {
    throw new GymError('Target changed during review.')
  }
  await assert.rejects(agents.openai(env, 'fixture'), /Target changed/)
  env.act = () => {
    throw Error('PRIVATE')
  }
  await assert.rejects(agents.openai(env, 'fixture'), (e) => /Chrome/.test(e.message) && !e.message.includes('PRIVATE'))
})

test('a temporary OpenAI outage after a click only retries inference', async (t) => {
  const env = mockDriver()
  let clicks = 0,
    requests = 0
  env.act = () => {
    clicks++
  }
  t.mock.method(globalThis, 'fetch', async () => {
    requests++
    if (requests === 2) return Response.json({ error: {} }, { status: 503, headers: { 'retry-after-ms': '1' } })
    return Response.json(replies.openai[requests === 1 ? 0 : 1])
  })
  assert.equal(await agents.openai(env, 'fixture'), 'Done')
  assert.equal(clicks, 1)
  assert.equal(requests, 3)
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
    const code = query(name, 'dependent')
    calls.push((click.steps ?? click.content)[0], (code.steps ?? code.content)[0])
    const sequence = [bad, click, done]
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
      code: () => assert.fail('Code dispatched after a skipped action'),
      skip: async (message) => events.push(message),
      act: async (a) => events.push(a.type),
    }
    assert.equal(await agents[name](env, 'fixture'), 'Done')
    assert.match(events[0], /Skipped unknown_action/)
    assert.deepEqual(events.slice(1), name === 'gemini' ? ['click'] : ['click', 'screenshot'])
    assert.match(JSON.stringify(requests[1]), /Skipped unknown_action/)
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
  let message = 'Quota exceeded private-project-name, limit: 0',
    status = 429
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { message, details: [{ retryDelay: '4.2s' }] } }, { status }),
  )
  await assert.rejects(
    agents.gemini(env, 'test-fixture'),
    (e) => e.message.includes('zero quota') && !e.message.includes('private-project-name'),
  )
  message = 'Per minute request limit'
  await assert.rejects(agents.gemini(env, 'test-fixture'), /Retry in 5 seconds/)
  status = 400
  message = 'Private text token count exceeds maximum'
  await assert.rejects(
    agents.gemini(env, 'test-fixture'),
    (e) => e.provider && /request size/.test(e.message) && !e.message.includes('Private'),
  )
  status = 402
  await assert.rejects(agents.gemini(env, 'test-fixture'), /payment.*402/)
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

for (const name of Object.keys(agents))
  test(name + ' keeps its own action and result history beyond 100 turns', async (t) => {
    const env = mockDriver()
    let turn = 0
    let metered = 0
    env.usage = () => metered++
    env.code = () => 'result-' + turn
    t.mock.method(globalThis, 'fetch', async (_, init) => {
      const req = JSON.parse(init.body)
      if (turn) {
        if (name === 'gemini') {
          assert.equal(req.previous_interaction_id, 'intq' + turn)
          assert.equal(req.input[0].call_id, 'q' + turn)
          assert.equal(req.input[0].result[0].text, 'result-' + turn)
        } else {
          const history = JSON.stringify(req.messages || req.input)
          assert(history.includes('"result-1"'))
          assert(history.includes('"result-' + turn + '"'))
          assert(history.includes('Get_Organizations'))
        }
      }
      if (name === 'claude') assert.equal(req.max_tokens, 128000)
      return Response.json(++turn <= 102 ? query(name, 'q' + turn) : replies[name][1])
    })
    assert.equal(await agents[name](env, 'fixture'), 'Done')
    assert.equal(metered, 103)
  })

test('Claude can repeat a key through the same checked driver as a single key', async (t) => {
  const env = mockDriver(),
    actions = []
  env.act = (a) => {
    actions.push(a.keys)
  }
  const seq = [
    {
      content: [
        { type: 'tool_use', toolset_name: 'computer', name: 'key', id: 'c1', input: { text: 'Down', repeat: 3 } },
      ],
    },
    replies.claude[1],
  ]
  t.mock.method(globalThis, 'fetch', async () => Response.json(seq.shift()))
  assert.equal(await agents.claude(env, 'fixture'), 'Done')
  assert.deepEqual(actions, [['Down'], ['Down'], ['Down']])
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
    assert.match(JSON.stringify(requests[2]), /Typing skipped/)
  })
}

test('Gemini acknowledges only the specific code call a reviewer approved', async (t) => {
  const checked = query('gemini', 'checked')
  checked.steps[0].safety_decision = { decision: 'require_confirmation' }
  const sequence = [checked, query('gemini', 'ordinary'), replies.gemini[1]]
  const requests = [],
    events = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json(sequence.shift())
  })
  const env = mockDriver()
  env.approve = () => events.push('approve')
  env.code = () => {
    events.push('run')
    return '{"value":42}'
  }
  assert.equal(await agents.gemini(env, 'fixture'), 'Done')
  assert.deepEqual(events, ['approve', 'run', 'run'])
  const output = (i) => JSON.parse(requests[i].input[0].result[0].text)
  assert.deepEqual(output(1), { value: 42, safety_acknowledgement: true })
  assert.deepEqual(output(2), { value: 42 })
})

test('OpenAI cleanup keeps textual checkpoints and sends just the live screen', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json(replies.openai[1])
  })
  const env = { ...mockDriver(), task: 'Cleanup only. Original name: Support', originals: [Buffer.from('before')] }
  assert.equal(await agents.openai(env, 'fixture'), 'Done')
  const [prompt, ...images] = requests[0].input[0].content
  assert.match(prompt.text, /Original name: Support/)
  assert.deepEqual(images, [
    { type: 'input_image', detail: 'original', image_url: 'data:image/png;base64,' + env.png().toString('base64') },
  ])
})
