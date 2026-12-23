import test from 'node:test'
import assert from 'node:assert/strict'
import { recordUsage } from '../meter.mjs'
import { agents, models } from '../agents.mjs'

function cost(model, usage, n) {
  const r = { model, version: models[model].id }
  recordUsage(r, usage)
  assert(Math.abs(r.meter.usd * 1e6 - n) < 1e-7)
  return r
}

test('all advertised models are priced and the selected version determines the estimate', () => {
  const rates = {
    'claude-opus-5-6': 24,
    'claude-opus-5-5': 24,
    'claude-sonnet-5-6': 12,
    'gpt-6.3-astra': 48,
    'gpt-6.2-sol': 12,
    'gpt-6.1-terra': 6,
    'gemini-4-neon': 18,
    'gemini-4-carbon': 24,
    'gemini-4-hydrogen': 9,
    'gemini-helium': 9,
  }
  for (const [model, info] of Object.entries(models)) {
    for (const version of Object.keys(info.versions)) {
      const r = { model, version }
      recordUsage(r, { input_tokens: 100000, output_tokens: 100000 })
      assert.equal(r.meter.usd, rates[version] / 10, version)
      delete rates[version]
    }
  }
  assert.deepEqual(rates, {})
  const sol = { model: 'openai', version: 'gpt-6.2-sol' }
  recordUsage(sol, { input_tokens: 272001, output_tokens: 100 })
  assert.deepEqual(sol.meter.usage[0].rates, [4, 15, 0.2, 5, 10])
})

test('Claude bills distinct input, cache reads and both cache write durations', () => {
  const r = cost(
    'claude',
    {
      input_tokens: 100,
      output_tokens: 20,
      cache_read_input_tokens: 500,
      cache_creation_input_tokens: 35,
      cache_creation: { ephemeral_1h_input_tokens: 5 },
    },
    400 + 400 + 100 + 150 + 40,
  )
  assert.equal(r.meter.input, 635)
  recordUsage(r, { input_tokens: 5, output_tokens: 7 })
  recordUsage(r, null)
  assert.equal(r.meter.missing, 1)
  assert.equal(r.meter.responses, 3)
  assert.equal(r.meter.usage.length, 3)
  assert.equal(r.meter.usage[2].missing, true)
  assert.equal(
    r.meter.usage.reduce((sum, x) => sum + (x.usd ?? 0), 0),
    r.meter.usd,
  )
  assert.equal(r.meter.output, 27)
  assert.equal(Math.round(r.meter.usd * 1e6), 1250)
})
test('OpenAI discounts cache hits once and applies the long context band to each response', () => {
  cost(
    'openai',
    {
      input_tokens: 400,
      output_tokens: 50,
      input_tokens_details: {
        cached_tokens: 100,
        cache_write_tokens: 100,
        cache_write_tokens_details: { ttl_12h_tokens: 20 },
      },
    },
    1600 + 2000 + 40 + 800 + 400,
  )
  cost('openai', { input_tokens: 300000, output_tokens: 20 }, 300000 * 16 + 20 * 60)
})
test('Gemini adds separately reported thinking tokens once', () => {
  const u = { total_input_tokens: 300, total_cached_tokens: 100, total_output_tokens: 10, total_thought_tokens: 20 }
  cost('gemini', { ...u, total_tokens: 330 }, 600 + 15 + 450)
  cost('gemini', { ...u, total_tokens: 310 }, 600 + 15 + 150)
})
test('missing or inconsistent usage stays unpriced, never free', () => {
  const r = { model: 'openai', version: models.openai.id }
  for (const u of [undefined, {}, { input_tokens: 1, output_tokens: 2, input_tokens_details: { cached_tokens: 9 } }])
    recordUsage(r, u)
  assert.equal(r.meter.missing, 3)
  assert.equal(r.meter.responses, 3)
  assert.equal(r.meter.usage.length, 3)
  assert.equal(r.meter.usage[2].missing, true)
  assert.equal(
    r.meter.usage.reduce((sum, x) => sum + (x.usd ?? 0), 0),
    r.meter.usd,
  )
})
test('Claude preserves the full history beyond 16 screenshots and records every response', async (t) => {
  let turns = 0,
    observed = 0,
    previous = []
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const { messages } = JSON.parse(options.body)
    assert.equal(messages.length, 1 + 2 * turns)
    assert.deepEqual(messages.slice(0, previous.length), previous)
    previous = messages
    const block =
      ++turns <= 22
        ? { type: 'tool_use', toolset_name: 'computer', id: 'c' + turns, name: 'screenshot', input: {} }
        : { type: 'text', text: 'Done' }
    return Response.json({ content: [block], usage: { input_tokens: 101, output_tokens: 23 } })
  })
  const env = {
    task: 'test',
    signal: new AbortController().signal,
    png: () => Buffer.from(String(turns)),
    act: async () => {},
    usage: (u) => {
      observed += u.input_tokens
    },
  }
  assert.equal(await agents.claude(env, 'test-fixture'), 'Done')
  assert.equal(previous.filter((m) => m.content[0].content?.[0]?.type === 'image').length, 22)
  assert.equal(observed, 23 * 101)
})
test('provider balance issues are distinguished without retaining the provider message', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { message: 'credit balance too low for private-account' } }, { status: 400 }),
  )
  const env = {
    task: 'test',
    signal: new AbortController().signal,
    png: () => Buffer.alloc(0),
    usage: () => assert.fail(),
  }
  await assert.rejects(
    agents.claude(env, 'test-fixture'),
    (e) => e.message.includes('billing limit') && !e.message.includes('private-account'),
  )
})
