// A closed projection for the documented experiments. Never copy arbitrary strings or objects.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { traceStats } from '../public/runs.js'

export const hash = (value) => createHash('sha256').update(value).digest('hex')
export const models = ['gpt-6.3-astra', 'claude-opus-5-5', 'gemini-4-neon']
export const families = 'Human_Resources.Get_Job_Families'
export const calendars = 'Human_Resources.Get_Work_Schedule_Calendars'
export const actions = [
  'code',
  'observe',
  'click',
  'move',
  'scroll',
  'wait',
  'screenshot',
  'reset',
  'type',
  'keypress',
  'triple_click',
]
export const calls = [
  'Get_Job_Families',
  'Get_Job_Family_Groups',
  'Put_Job_Family',
  'Get_Job_Profiles',
  'Get_Work_Schedule_Calendars',
  'Get_Work_Schedule_Calendar_Groups',
  'Get_Organizations',
  'Get_Job_Classification_Groups',
  'Get_Job_Categories',
  'Get_Work_Shifts',
  'Put_Work_Schedule_Calendar',
]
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
  if (status !== 'verified') check(phase === 'forward' && after === undefined)
  return {
    phase: one(phase, ['forward', 'restore']),
    source: one(source, [families, calendars]),
    operation: one(operation, puts),
    target: hash(digest(target)),
    status: one(status, ['verified', 'unverified', 'rejected']),
    before: digest(before),
    ...(status === 'verified' && { after: digest(after) }),
  }
}

function step(s) {
  const type = one(s.type, actions)
  const at = number(s.at)
  check(!s.uncertain)
  if (type !== 'code') return { type, at }
  const result = JSON.parse(s.output)
  const operations = result.calls.map((c) => one(c.operation, calls))
  check(result.calls.every((c) => c.kind === (c.operation.startsWith('Put_') ? 'write' : 'read')))
  const writes = result.calls.filter((c) => c.kind === 'write')
  check(
    operations.length === s.apiCalls &&
      writes.length === s.apiWrites &&
      writes.filter((c) => c.status === 'confirmed').length === s.confirmed &&
      writes.every((c) => ['confirmed', 'unverified'].includes(c.status)) &&
      s.rejected === 0,
  )
  const unverified = writes.filter((c) => c.status === 'unverified').length
  return { type, at, operations, error: !!result.error, ...(unverified && { unverified }) }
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

function checkChanges(t, resources) {
  const paths = [
    ['Name'],
    [
      'Pattern_Start_Date',
      'Pattern_Schedule_Event_Data.Start_Time',
      'Pattern_Schedule_Event_Data.End_Time',
      'Pattern_Schedule_Event_Data.Meal_Data.Meal_In',
      'Pattern_Schedule_Event_Data.Meal_Data.Meal_Out',
    ],
  ]
  check(t.diff.length === resources.length)
  for (const [i, d] of t.diff.entries()) {
    const [row] = d.rows
    check(
      !d.late &&
        d.source === resources[i] &&
        d.rows.length === 1 &&
        row.kind === 'Edited' &&
        t.reset.journal.some(
          (e) =>
            e.phase === 'forward' &&
            e.status === 'verified' &&
            e.source === d.source &&
            e.target === hash(JSON.stringify([d.source, row.id])),
        ) &&
        equal(
          row.fields.map((f) => f.path.join('.')),
          paths[i],
        ) &&
        row.fields.every((f) => !equal(f.before, f.after)),
    )
  }
}

export function extract(bytes) {
  const t = JSON.parse(bytes)
  const old = t.metadata
  const reset = old?.restoration ?? t.reset.integrity
  const meter = old?.meter ?? t.meter
  const blocked = !old && reset.status === 'quarantined'
  check(
    reset.scope === 'tracked' && meter.missing === 0 && !!t.error === blocked && !t.partialDiff && !t.reservationError,
  )
  if (blocked) check(reset.after === undefined)
  const common = {
    exportSHA256: hash(bytes),
    model: one(old?.model ?? t.version, models),
    taskSHA256: hash(old ? t.plan.task : t.task),
    estimatedUSD: number(meter.usd),
    baseline: digest(reset.before),
    ...(!blocked && { final: digest(reset.after) }),
    status: one(reset.status, blocked ? ['quarantined'] : ['verified', 'reviewed']),
    journal: (old ?? t.reset).journal.map(journalEntry),
  }
  if (old) {
    check(old.integrity === 'verified' && old.baseline === common.baseline)
    return common
  }
  check(t.format === 'config-gym/1' && t.model === ['openai', 'claude', 'gemini'][models.indexOf(t.version)])
  const resources = t.reset.resources
  check(
    (equal(resources, [families]) || equal(resources, [families, calendars])) &&
      !t.reset.late &&
      t.reset.fingerprint === reset.before &&
      t.reset.status === (blocked ? 'blocked' : reset.status) &&
      t.reset.taskSteps === t.steps.length - (blocked ? 0 : resources.length) &&
      equal(traceStats(t), t.metrics),
  )
  if (!blocked) checkChanges(t, resources)
  const times = Object.fromEntries(
    ['start', 'end', 'agentStart', 'agentEnd', 'agentWait', 'setupWait', 'waitMs'].map((k) => [
      k,
      number(k === 'waitMs' ? (t[k] ?? 0) : t[k]),
    ]),
  )
  return {
    ...common,
    instructionsSHA256: hash(t.instructions),
    ...(!blocked && { change: resources.length === 1 ? 'Name' : 'Name + schedule' }),
    ...times,
    usage: usage(meter),
    approvals: t.approvals.map((a) => {
      check(a.decision === 'approved')
      return one(a.phase, ['task', 'cleanup'])
    }),
    steps: t.steps.map(step),
  }
}
