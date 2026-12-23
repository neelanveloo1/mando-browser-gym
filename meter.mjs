// Estimated USD per million tokens, 2026-12-23.
// Columns: fresh input, output, cache read, short write, long write.
const prices = {
  'claude-opus-5-6': [4, 20, 0.2, 5, 8],
  'claude-sonnet-5-6': [2, 10, 0.1, 2.5, 4],
  'gemini-4-carbon': [4, 20, 0.2, 0, 0],
  'gemini-helium': [1.5, 7.5, 0.075, 0, 0],
  'gemini-4-hydrogen': [1.5, 7.5, 0.075, 0, 0],
  'gpt-6.2-sol': [2, 10, 0.1, 2.5, 5],
  'gpt-6.1-terra': [1, 5, 0.05, 1.25, 2.5],
  'claude-opus-5-5': [4, 20, 0.2, 5, 8],
  'gemini-4-neon': [3, 15, 0.15, 0, 0],
  'gpt-6.3-astra': [8, 40, 0.4, 10, 20],
}
const valid = (n) => Number.isSafeInteger(n) && n >= 0

export function recordUsage(run, usage) {
  run.meter ??= { responses: 0, missing: 0, input: 0, output: 0, cached: 0, writes: 0, usd: 0, usage: [] }
  const m = run.meter
  m.responses++
  const phase = run.reset?.status === 'restoring' ? 'cleanup' : 'task'
  const u = usage || {}
  const d = u.input_tokens_details || {}
  const cached = u.cache_read_input_tokens ?? d.cached_tokens ?? u.total_cached_tokens ?? 0
  const long = u.cache_creation?.ephemeral_1h_input_tokens ?? d.cache_write_tokens_details?.ttl_12h_tokens ?? 0
  const writes = u.cache_creation_input_tokens ?? d.cache_write_tokens ?? long
  const input = u.input_tokens ?? u.total_input_tokens
  // Anthropic lists fresh input separately. OpenAI and Google include cached input.
  const fresh = run.model === 'claude' ? input : input - cached - writes
  let output = u.output_tokens ?? u.total_output_tokens
  if (run.model === 'gemini' && valid(output)) {
    const thoughts = u.total_thought_tokens ?? u.total_reasoning_tokens ?? 0
    if (!valid(u.total_tokens) || u.total_tokens >= input + output + thoughts) output += thoughts
  }
  const tokens = [fresh, output, cached, writes - long, long]
  let rates = Object.hasOwn(prices, run.version) && prices[run.version]
  if (rates && run.model === 'openai' && input > 272000) rates = rates.map((rate, i) => rate * (i === 1 ? 1.5 : 2))
  if (!rates || !valid(input) || !tokens.every(valid)) {
    m.usage.push({ phase, missing: true })
    m.missing++
    return
  }
  m.input += fresh + cached + writes
  m.cached += cached
  m.writes += writes
  m.output += output
  const usd = tokens.reduce((sum, n, i) => sum + n * rates[i], 0) / 1e6
  m.usage.push({ phase, tokens, rates, usd })
  m.usd += usd
}
