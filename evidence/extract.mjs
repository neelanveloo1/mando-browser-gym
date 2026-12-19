// A closed projection for the two documented experiments. Never copy arbitrary strings or objects.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { traceStats } from '../public/runs.js'

export const hash = (value) => createHash('sha256').update(value).digest('hex')
export const models = ['gpt-6.3-astra', 'claude-opus-5-5', 'gemini-4-neon']
export const families = 'Human_Resources.Get_Job_Families'
export const calendars = 'Human_Resources.Get_Work_Schedule_Calendars'
export const actions = ['code', 'observe', 'click', 'move', 'scroll', 'wait', 'screenshot', 'reset']
export const calls = ['Get_Job_Families', 'Get_Job_Family_Groups', 'Put_Job_Family']
const puts = ['Human_Resources.Put_Job_Family', 'Human_Resources.Put_Work_Schedule_Calendar']
const count = (n) => Number.isSafeInteger(n) && n >= 0
function check(ok) {
  if (!ok) throw Error('Unsupported or incomplete evidence. Inspect the private source locally.')
}
const one = (v, allowed) => {
  check(allowed.includes(v))
  return v
}
const number = (v) => {
  check(Number.isFinite(v) && v >= 0)
  return v
}
const digest = (v) => {
  check(typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
  return v
}

function journalEntry({ phase, source, operation, target, status, before, after }) {
  check(status === 'verified')
  return {
    phase: one(phase, ['forward', 'restore']),
    source: one(source, [families, calendars]),
    operation: one(operation, puts),
    target: hash(digest(target)),
    status,
    before: digest(before),
    after: digest(after),
  }
}

function step(s) {
  const type = one(s.type, actions)
  const at = number(s.at)
  check(!s.uncertain)
  if (type !== 'code') return { type, at }
  const result = JSON.parse(s.output)
  const operations = result.calls.map((c) => one(c.operation, calls))
  check(result.calls.every((c) => c.kind === (c.operation === 'Put_Job_Family' ? 'write' : 'read')))
  const writes = result.calls.filter((c) => c.kind === 'write')
  check(
    operations.length === s.apiCalls &&
      writes.length === s.apiWrites &&
      writes.length === s.confirmed &&
      writes.every((c) => c.status === 'confirmed') &&
      s.rejected === 0,
  )
  return { type, at, operations, error: !!result.error }
}

function usage(meter) {
  const { responses, missing, usage } = meter
  check(missing === 0 && responses === usage.length && responses > 0)
  const tokens = [0, 0, 0, 0, 0]
  const rates = usage[0].rates.map(number)
  check(rates.length === 5)
  for (const u of usage) {
    check(u.phase === 'task' && equal(u.rates, rates) && u.tokens.length === 5 && u.tokens.every(count))
    const usd = u.tokens.reduce((a, n, i) => a + n * rates[i], 0) / 1e6
    check(Math.abs(number(u.usd) - usd) < 1e-10)
    u.tokens.forEach((n, i) => {
      tokens[i] += n
    })
  }
  return { responses, missing, tokens, rates }
}

export function extract(bytes) {
  const t = JSON.parse(bytes)
  const old = t.metadata
  const reset = old?.restoration ?? t.reset.integrity
  const meter = old?.meter ?? t.meter
  check(reset.scope === 'tracked' && meter.missing === 0 && !t.error && !t.partialDiff && !t.reservationError)
  const common = {
    exportSHA256: hash(bytes),
    model: one(old?.model ?? t.version, models),
    taskSHA256: hash(old ? t.plan.task : t.task),
    estimatedUSD: number(meter.usd),
    baseline: digest(reset.before),
    final: digest(reset.after),
    status: one(reset.status, ['verified', 'reviewed']),
    journal: (old ?? t.reset).journal.map(journalEntry),
  }
  if (old) {
    check(old.integrity === 'verified' && old.baseline === common.baseline)
    return common
  }
  check(t.format === 'config-gym/1' && t.model === ['openai', 'claude', 'gemini'][models.indexOf(t.version)])
  check(
    equal(t.reset.resources, [families]) &&
      !t.reset.late &&
      t.reset.fingerprint === reset.before &&
      t.reset.status === reset.status &&
      t.reset.taskSteps === t.steps.length - 1 &&
      equal(traceStats(t), t.metrics),
  )
  const [d] = t.diff,
    [row] = d.rows,
    [field] = row.fields
  check(
    t.diff.length === 1 &&
      !d.late &&
      d.source === families &&
      d.rows.length === 1 &&
      row.kind === 'Edited' &&
      row.fields.length === 1 &&
      equal(field.path, ['Name']) &&
      field.before !== field.after,
  )
  const times = Object.fromEntries(
    ['start', 'end', 'agentStart', 'agentEnd', 'agentWait', 'setupWait', 'waitMs'].map((k) => [k, number(t[k])]),
  )
  return {
    ...common,
    instructionsSHA256: hash(t.instructions),
    change: 'Name',
    ...times,
    usage: usage(meter),
    approvals: t.approvals.map((a) => {
      check(a.decision === 'approved')
      return one(a.phase, ['task', 'cleanup'])
    }),
    steps: t.steps.map(step),
  }
}
