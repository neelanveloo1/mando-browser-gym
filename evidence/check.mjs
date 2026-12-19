// Offline consistency checks. No network access or evaluation of model-generated code.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual as equal } from 'node:util'
import { timing } from '../public/runs.js'
import { extract, hash, families, calendars, models, actions, calls } from './extract.mjs'

const manifest = JSON.parse(readFileSync(new URL('manifest.json', import.meta.url)))
function read(name) {
  const bytes = readFileSync(new URL(name + '.json', import.meta.url))
  assert.equal(hash(bytes), manifest[name], name + ' changed')
  return JSON.parse(bytes)
}
const sha = (value) => assert.match(value, /^[a-f0-9]{64}$/)
const fingerprint = (entries, field) => hash(JSON.stringify(entries.map((e) => [e.source, e[field]])))

export function verify(r, legacy = false) {
  for (const v of [r.exportSHA256, r.taskSHA256, r.baseline, r.final]) sha(v)
  assert(models.includes(r.model) && Number.isFinite(r.estimatedUSD) && r.estimatedUSD > 0)
  const sources = legacy ? [families, calendars] : [families]
  const edits = r.journal.slice(0, sources.length)
  const undo = r.journal.slice(sources.length).reverse()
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
  assert.equal(r.status, legacy ? 'verified' : 'reviewed')
  if (legacy) return
  sha(r.instructionsSHA256)
  assert.equal(r.change, 'Name')
  assert(r.approvals.at(-1) === 'cleanup' && r.approvals.every((p) => ['cleanup', 'task'].includes(p)))
  const { tokens, rates, missing, responses } = r.usage
  assert(missing === 0 && Number.isSafeInteger(responses) && responses > 0)
  assert(tokens.length === 5 && tokens.every((n) => Number.isSafeInteger(n) && n >= 0))
  assert(rates.length === 5 && rates.every((n) => Number.isFinite(n) && n >= 0))
  assert(Math.abs(tokens.reduce((a, n, i) => a + n * rates[i], 0) / 1e6 - r.estimatedUSD) < 1e-10)
  assert([r.setupWait, r.agentWait, r.waitMs].every((ms) => Number.isSafeInteger(ms) && ms >= 0))
  assert(r.setupWait + r.agentWait <= r.waitMs)
  assert(r.steps.every((s) => actions.includes(s.type)))
  assert(r.steps.filter((s) => s.type === 'reset').length === 1)
  for (const s of r.steps)
    if (s.type === 'code') {
      assert(typeof s.error === 'boolean')
      assert(s.operations.every((op) => calls.includes(op)))
    }
  const times = [r.start, r.agentStart, ...r.steps.slice(0, -1).map((s) => s.at), r.agentEnd, r.steps.at(-1).at, r.end]
  assert(times.every((n, i) => Number.isSafeInteger(n) && (!i || n >= times[i - 1])))
  assert(Object.values(timing(r)).every((n) => Number.isSafeInteger(n) && n >= 0))
  assert.equal(r.steps.at(-1).type, 'reset')
  const operations = r.steps.filter((s) => s.type === 'code').flatMap((s) => s.operations)
  const clicks = r.steps.filter((s) => s.type === 'click').length
  assert(clicks && operations.includes('Get_Job_Families'))
  assert.deepEqual(
    operations.filter((op) => op.startsWith('Put_')),
    ['Put_Job_Family'],
  )
  return { calls: operations.length, clicks, agentMs: timing(r).agent }
}

function archive() {
  const records = new Map()
  for (const group of [
    ['handoff-openai', 'handoff-claude', 'handoff-gemini', 'repeat-openai'],
    ['calendar-openai', 'calendar-claude'],
  ]) {
    const ref = read(group[0])
    for (const [i, name] of group.entries()) {
      const r = read(name)
      assert.equal(r.model, models[i % models.length])
      const stats = verify(r, name.startsWith('calendar'))
      for (const k of ['taskSHA256', 'instructionsSHA256', 'journal']) assert.deepEqual(r[k], ref[k])
      records.set(r.exportSHA256, r)
      console.log(name, r.status, '$' + r.estimatedUSD.toFixed(4), stats ?? 'legacy journal')
    }
  }
  assert.equal(records.size, 6)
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
    assert(files.length, 'Supply at least one private handoff export')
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
