export const isCodex = (r) => r.meter?.source === 'Codex'
export const priced = (r) => r.meter?.responses > r.meter?.missing
export const unscored = (r) => !!(r.end && r.error && !(r.stepCount ?? r.steps.length))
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
// Keep all attempts visible, including failed launches. Nothing here grades a task.
export function coverage(attempts) {
  if (attempts.length < 2) return ''
  const notes = []
  const differs = (field) => new Set(attempts.map(field)).size > 1
  if (differs((r) => r.runnerSHA256)) notes.push('Different or missing runner builds. Review these runs separately.')
  else if (attempts.some((r) => !r.runnerSHA256))
    notes.push('Runner build unknown. Treat these runs as historical examples.')
  if (differs((r) => r.instructions) || attempts.some((r) => !r.instructions))
    notes.push('Agent instructions differ or are missing.')
  if (differs((r) => r.oauth)) notes.push('Workday REST and WQL access may differ.')
  if (attempts.some((r) => r.incompleteFrames)) notes.push('Some replay screens are missing.')
  if (attempts.some((r) => r.error)) notes.push('Includes a stopped run.')
  if (attempts.some((r) => r.approvalCount ?? r.approvals?.length)) notes.push('Check manual approvals in Run details.')
  if (attempts[0].reset?.scope !== 'auto') notes.push('Changes were kept. Check the starting state for each run.')
  else {
    if (differs((r) => JSON.stringify(r.reset?.preflight)))
      notes.push('The gym checked different records before the agents started.')
    if (attempts.some((r) => r.reset?.late?.length))
      notes.push('Tracking started after a possible edit. Check the original settings in Workday.')
    if (differs((r) => JSON.stringify(r.reset?.resources))) notes.push('Tracked records differ across runs.')
    else if (attempts.some((r) => !r.reset?.fingerprint))
      notes.push('The gym couldn’t verify that every run started with the same records.')
    else if (differs((r) => r.reset.fingerprint)) notes.push('Starting records differ across runs.')
    if (attempts.some((r) => r.end && (r.reset?.status !== 'verified' || r.reservationError)))
      notes.push('Verify the reset in Workday before comparing runs.')
  }
  return notes.join(' ')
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
  r.clicks ??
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
      'runnerSHA256',
      'oauth',
      'explore',
      'tenant',
      'task',
      'frame',
      'incompleteFrames',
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
        'preflight',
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
    ...(run.billing && { billing: fields(run.billing, ['ids', 'day', 'source', 'cents']) }),
    ...((run.setupFees || run.evaluation || run.regrade) && {
      setupFees: costsFor([run]).checks.map(({ model, meter }) => ({
        model,
        meter: meter && fields(meter, ['responses', 'missing', 'usd']),
      })),
    }),
    meter:
      run.meter &&
      fields(run.meter, ['source', 'responses', 'missing', 'input', 'output', 'cached', 'writes', 'usd', 'usage']),
    review: run.review && fields(run.review, ['verdict', 'note', 'wrong', 'at']),
  }
}
