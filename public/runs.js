export const isCodex = (r) => r.meter?.source === 'Codex'
export const priced = (r) => r.meter?.responses > r.meter?.missing
export const unscored = (r) => !!(r.end && r.error && !r.steps.length)
export const needsReview = (r) => !!r.end && !unscored(r) && !r.review && Number.isInteger(r.frame)
// Old tabs retained the restore action, but no proof of the final readback.
export function archivedReset(run) {
  if (run.reset) return run.reset
  const taskSteps = run.steps.findIndex((step) => step.type === 'reset')
  const action = run.steps[taskSteps]?.action
  if (!action) return
  return {
    scope: 'legacy',
    status: 'recorded',
    message: 'The replay includes the restore request. This older recording did not save the verification result.',
    taskSteps,
  }
}
export const sameTask = (a, b) =>
  a.task === b.task &&
  a.tenant === b.tenant &&
  a.reset?.scope === b.reset?.scope &&
  (a.reset?.scope === 'auto' || a.reset?.fingerprint === b.reset?.fingerprint)
export function coverage(attempts) {
  attempts = attempts.filter((r) => !unscored(r))
  if (attempts.length < 2 || attempts[0].reset?.scope !== 'auto') return ''
  if (attempts.some((r) => r.reset.late?.length))
    return 'Tracking started after a possible edit. Check the original settings in Workday.'
  const sets = new Set(attempts.map((r) => JSON.stringify(r.reset.resources || [])))
  if (sets.size > 1) return 'Tracked records differ across runs. Check which records each run included.'
  if (attempts.some((r) => !r.reset.fingerprint))
    return 'The gym couldn’t verify that every run started with the same records.'
  if (new Set(attempts.map((r) => r.reset.fingerprint)).size > 1) return 'Starting records differ across runs.'
  return attempts.some((r) => r.end && (r.reset.status !== 'verified' || r.reservationError))
    ? 'Verify the reset in Workday before comparing runs.'
    : ''
}
export function timing(r, now = Date.now()) {
  if (!r.agentStart) return
  const end = r.end ?? now,
    wait = (r.waitMs || 0) + (r.pending?.since ? now - r.pending.since : 0)
  const setup = r.agentStart - r.start - r.setupWait
  const agent = (r.agentEnd ?? end) - r.agentStart - (r.agentWait ?? wait - r.setupWait)
  const check = r.evaluation ? (r.evaluation.end ?? end) - r.evaluation.start : 0
  return { setup, agent, wait, ...(r.evaluation && { check }), cleanup: end - r.start - setup - agent - wait - check }
}
export function workspace(state, known, hash) {
  return known || state.workday === 'Ready' || state.runs.length > 0 || ['#runs', '#new'].includes(hash)
}
// Account for charges on archived runs from earlier releases.
const regrades = (r) => (r.regrade ? [...(r.regrade.previous || []), r.regrade] : [])
const fees = (v) => (v.judges ? [...v.charges, ...v.judges] : [v])
export function costsFor(attempts, settled = () => false) {
  return {
    api: attempts.filter((r) => !isCodex(r) && !settled(r)),
    codex: attempts.filter((r) => isCodex(r) && priced(r)),
    checks: attempts
      .flatMap((r) => [r.evaluation, ...regrades(r), ...(r.setupFees || [])])
      .filter(Boolean)
      .flatMap(fees),
  }
}
// Older tabs can save a script's receipts without its summary counters.
export function apiTotals(steps) {
  let calls = 0,
    writes = 0,
    confirmed = 0,
    rejected = 0
  for (const step of steps) {
    if (step.type !== 'code') continue
    let receipts = []
    if (step.confirmed == null) {
      try {
        const { calls } = JSON.parse(step.output)
        if (Array.isArray(calls)) receipts = calls
      } catch {}
    }
    calls += step.apiCalls ?? (receipts.length || Number(/Query ·/.test(step.action)))
    const edits = receipts.filter((c) => c?.kind === 'write')
    writes += step.apiWrites ?? edits.length
    confirmed += step.confirmed ?? edits.filter((c) => c.status === 'confirmed').length
    rejected += step.rejected ?? edits.filter((c) => c.status === 'rejected').length
  }
  return { calls, writes, confirmed, rejected, unverified: writes - confirmed - rejected }
}

export const clickCount = (r) =>
  r.steps
    .slice(0, r.reset?.taskSteps)
    .reduce((n, s) => n + ({ click: 1, double_click: 2, triple_click: 3 }[s.type] || 0), 0)

// Count dispatched tools before cleanup. Passive screen updates and skipped inputs are not actions.
export function traceStats(run) {
  const steps = run.steps.slice(0, run.reset?.taskSteps)
  const totals = apiTotals(steps)
  let previous,
    switches = 0,
    scripts = 0,
    browserActions = 0
  for (const { type } of steps) {
    if (['observe', 'blocked', 'reset'].includes(type)) continue
    const tool = type === 'code' ? 'code' : 'browser'
    if (previous && previous !== tool) switches++
    if (tool === 'code') scripts++
    else browserActions++
    previous = tool
  }
  return { ...totals, reads: totals.calls - totals.writes, scripts, browserActions, switches, timingMs: timing(run) }
}

export function snapshot(run) {
  const fields = (object, keys) =>
    Object.fromEntries(keys.filter((k) => Object.hasOwn(object, k)).map((k) => [k, object[k]]))
  return {
    ...fields(run, [
      'id',
      'start',
      'end',
      'instructions',
      'approvals',
      'reservationError',
      'agentStart',
      'agentEnd',
      'setupWait',
      'agentWait',
      'waitMs',
      'failureKind',
      'model',
      'version',
      'explore',
      'tenant',
      'task',
      'frame',
      'diff',
      'partialDiff',
      'beforeFrame',
      'browserInput',
      'error',
      'result',
    ]),
    ...(run.reset && {
      reset: fields(run.reset, [
        'scope',
        'journal',
        'integrity',
        'resources',
        'late',
        'status',
        'fingerprint',
        'taskSteps',
        'taskEnd',
        'taskUsd',
        'assisted',
        'message',
        'changes',
      ]),
    }),
    steps: run.steps.map((step) =>
      fields(step, [
        'at',
        'type',
        'action',
        'where',
        'approved',
        'uncertain',
        'code',
        'apiCalls',
        'apiWrites',
        'confirmed',
        'rejected',
        'output',
        'spend',
        'partial',
      ]),
    ),
    meter:
      run.meter &&
      fields(run.meter, ['source', 'responses', 'missing', 'input', 'output', 'cached', 'writes', 'usd', 'usage']),
    review: run.review && fields(run.review, ['verdict', 'note', 'wrong', 'at']),
  }
}
