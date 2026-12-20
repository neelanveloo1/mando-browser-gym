// Offline consistency checks. No network access or evaluation of model-generated code.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual as equal } from 'node:util'
import { clickCount, timing } from '../public/runs.js'
import { extract, hash, families, calendars, models, actions, calls } from './extract.mjs'

const manifest = JSON.parse(readFileSync(new URL('manifest.json', import.meta.url)))
function read(name) {
  const bytes = readFileSync(new URL(name + '.json', import.meta.url))
  assert.equal(hash(bytes), manifest[name], name + ' changed')
  return JSON.parse(bytes)
}
const sha = (value) => assert.match(value, /^[a-f0-9]{64}$/)
const fingerprint = (entries, field) => hash(JSON.stringify(entries.map((e) => [e.source, e[field]])))

function confirmed(r) {
  return r.journal.filter((e, i) => {
    if (e.status !== 'rejected') return true
    const { after, ...retry } = r.journal[i + 1]
    assert(retry.phase === 'forward' && retry.status === 'verified' && after)
    assert.deepEqual(e, { ...retry, status: 'rejected' })
    return false
  })
}

export function verify(r, legacy = false) {
  for (const v of [r.exportSHA256, r.taskSHA256, r.baseline, r.final]) sha(v)
  assert(models.includes(r.model) && Number.isFinite(r.estimatedUSD) && r.estimatedUSD > 0)
  const sources = legacy || r.change === 'Name + schedule' ? [families, calendars] : [families]
  const journal = confirmed(r)
  const edits = journal.slice(0, sources.length)
  const undo = journal.slice(sources.length).reverse()
  assert.deepEqual(
    edits.map((e) => e.source),
    sources,
  )
  assert.equal(undo.length, edits.length)
  for (const [i, e] of edits.entries()) {
    for (const v of [e.target, e.before, e.after]) sha(v)
    assert.equal(e.phase, 'forward')
    assert.equal(e.status, 'verified')
    assert.equal(e.operation, i === 0 ? 'Human_Resources.Put_Job_Family' : 'Human_Resources.Put_Work_Schedule_Calendar')
    assert.notEqual(e.before, e.after)
    assert.deepEqual(undo[i], { ...e, phase: 'restore', before: e.after, after: e.before })
  }
  assert.equal(r.baseline, fingerprint(edits, 'before'))
  assert.equal(r.final, fingerprint(undo, 'after'))
  if (legacy) return assert.equal(r.status, 'verified')
  assert.equal(r.change, sources.length === 1 ? 'Name' : 'Name + schedule')
  assert.equal(r.status, r.approvals.includes('cleanup') ? 'reviewed' : 'verified')
  if (r.status === 'reviewed') assert.equal(r.approvals.at(-1), 'cleanup')
  return attempt(r, edits, undo.length)
}

// A stopped attempt can corroborate the starting state and dispatched requests only.
export function verifyBlocked(r, ref) {
  sha(r.exportSHA256)
  assert.equal(r.status, 'quarantined')
  assert(!('final' in r) && !('change' in r))
  assert.equal(r.baseline, ref.baseline)
  const n = r.journal.length
  assert(n === 1 || n === 2)
  const expected = confirmed(ref).slice(0, n)
  expected[n - 1] = { ...expected[n - 1], status: 'unverified' }
  delete expected[n - 1].after
  assert.deepEqual(r.journal, expected)
  return attempt(r, expected, 0)
}

function attempt(r, edits, resets) {
  sha(r.instructionsSHA256)
  assert(r.approvals.every((p) => p === 'task' || (resets && p === 'cleanup')))
  assert(Number.isFinite(r.estimatedUSD) && r.estimatedUSD > 0)
  const { tokens, rates, missing, responses } = r.usage
  assert(missing === 0 && Number.isSafeInteger(responses) && responses > 0)
  assert(tokens.length === 5 && tokens.every((n) => Number.isSafeInteger(n) && n >= 0))
  assert(rates.length === 5 && rates.every((n) => Number.isFinite(n) && n >= 0))
  assert(Math.abs(tokens.reduce((a, n, i) => a + n * rates[i], 0) / 1e6 - r.estimatedUSD) < 1e-10)
  assert([r.setupWait, r.agentWait, r.waitMs].every((ms) => Number.isSafeInteger(ms) && ms >= 0))
  assert(r.setupWait + r.agentWait <= r.waitMs)
  assert(r.steps.every((s) => actions.includes(s.type)))
  const split = r.steps.length - resets
  assert(r.steps.slice(0, split).every((s) => s.type !== 'reset'))
  assert(r.steps.slice(split).every((s) => s.type === 'reset'))
  assert.equal(
    r.steps.reduce((n, s) => n + (s.unverified ?? 0), 0),
    resets ? 0 : 1,
  )
  if (!resets) assert.equal(r.steps.at(-1).unverified, 1)
  for (const s of r.steps)
    if (s.type === 'code') {
      assert(typeof s.error === 'boolean')
      assert(s.operations.every((op) => calls.includes(op)))
    }
  const times = [
    r.start,
    r.agentStart,
    ...r.steps.slice(0, split).map((s) => s.at),
    r.agentEnd,
    ...r.steps.slice(split).map((s) => s.at),
    r.end,
  ]
  assert(times.every((n, i) => Number.isSafeInteger(n) && (!i || n >= times[i - 1])))
  assert(Object.values(timing(r)).every((n) => Number.isSafeInteger(n) && n >= 0))
  const operations = r.steps.filter((s) => s.type === 'code').flatMap((s) => s.operations)
  const clicks = clickCount(r)
  assert((!resets || clicks) && operations.includes('Get_Job_Families'))
  assert.deepEqual(
    operations.filter((op) => op.startsWith('Put_')),
    edits.map((e) => e.operation.split('.')[1]),
  )
  const [fresh, output, cached, short, long] = tokens
  const uncachedUSD = ((fresh + cached + short + long) * rates[0] + output * rates[1]) / 1e6
  return { calls: operations.length, clicks, agentMs: timing(r).agent, uncachedUSD }
}

function archive() {
  const records = new Map()
  for (const group of [
    ['handoff-openai', 'handoff-claude', 'handoff-gemini', 'repeat-openai'],
    ['calendar-openai', 'calendar-claude'],
    ['pacific-openai', 'pacific-claude', 'pacific-gemini'],
  ]) {
    const ref = read(group[0])
    for (const [i, name] of group.entries()) {
      const r = read(name)
      assert.equal(r.model, models[i % models.length])
      const stats = verify(r, name.startsWith('calendar'))
      if (group[0] === 'handoff-openai') assert.equal(r.status, 'reviewed')
      if (group[0] === 'pacific-openai') assert.deepEqual(r.approvals, i === 2 ? ['task', 'cleanup'] : [])
      assert.deepEqual(confirmed(r), confirmed(ref))
      for (const k of ['taskSHA256', 'instructionsSHA256']) assert.deepEqual(r[k], ref[k])
      records.set(r.exportSHA256, r)
      console.log(name, r.status, '$' + r.estimatedUSD.toFixed(4), stats ?? 'legacy journal')
    }
  }
  const ref = read('pacific-openai')
  for (const [i, name] of ['blocked-claude', 'blocked-gemini'].entries()) {
    const r = read(name)
    assert.equal(r.model, models[i + 1])
    for (const k of ['taskSHA256', 'instructionsSHA256']) assert.equal(r[k], ref[k])
    const stats = verifyBlocked(r, ref)
    records.set(r.exportSHA256, r)
    console.log(name, r.status, '$' + r.estimatedUSD.toFixed(4), stats)
  }
  assert.equal(records.size, 11)
  const reads = read('readbacks')
  assert.equal(reads.length, 8)
  const journal = read('calendar-openai').journal
  for (const [i, row] of reads.entries()) {
    assert.equal(row.label, ['baseline', 'after GPT', 'after Claude', 'after Gemini'][Math.floor(i / 2)])
    assert.equal(row.key, journal[i % 2].source)
    assert.equal(row.hash, journal[i % 2].before)
    assert.equal(row.count, [57, 53][i % 2])
    assert(!i || Date.parse(row.at) > Date.parse(reads[i - 1].at))
  }
  return records
}

if (typeof import.meta.main !== 'boolean') throw Error('Use Node 24.10+ for evidence checks.')
if (import.meta.main) {
  const files = process.argv.slice(2)
  const own = files[0] === '--local'
  const records = own ? null : archive()
  if (own) {
    files.shift()
    assert(files.length, 'Supply at least one private completed export')
  }
  for (const file of files) {
    try {
      const r = extract(readFileSync(file))
      if (own) console.log(r.model, verify(r))
      else assert(equal(r, records.get(r.exportSHA256)))
    } catch {
      throw Error('Private export incomplete, unsupported or different from the archive. No source data printed.')
    }
  }
  console.log(
    files.length ? 'Private exports checked: ' + files.length : 'Checked redacted records only. No live Workday call.',
  )
}
