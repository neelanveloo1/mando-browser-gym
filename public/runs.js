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
  if (attempts.length < 2 || attempts[0].reset?.scope !== 'auto') return ''
  if (attempts.some((r) => r.reset.late?.length))
    return 'Some baselines were captured after possible edits. Compare manually.'
  const sets = new Set(attempts.map((r) => JSON.stringify(r.reset.resources || [])))
  if (sets.size > 1) return 'Tracked records differ across attempts. Check each run’s coverage.'
  if (attempts.some((r) => !r.reset.fingerprint)) return 'No shared API baseline verified across all attempts.'
  return new Set(attempts.map((r) => r.reset.fingerprint)).size > 1 ? 'Starting records differ across attempts.' : ''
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
export const regrades = (r) => (r.regrade ? [...(r.regrade.previous || []), r.regrade] : [])
export const fees = (v) => (v.judges ? [...v.charges, ...v.judges] : [v])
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

export function snapshot(run) {
  const fields = (object, keys) =>
    Object.fromEntries(keys.filter((k) => Object.hasOwn(object, k)).map((k) => [k, object[k]]))
  return {
    ...fields(run, [
      'id',
      'start',
      'end',
      'experiment',
      'reservationError',
      'agentStart',
      'agentEnd',
      'setupWait',
      'agentWait',
      'waitMs',
      'failureKind',
      'model',
      'judge',
      'setupFees',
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
    ...(run.evaluation && {
      evaluation: fields(run.evaluation, [
        'start',
        'end',
        'model',
        'version',
        'checks',
        'claims',
        'policy',
        'criteria',
        'plan',
        'judges',
        'charges',
        'panel',
        'confirmed',
        'coverage',
        'completed',
        'agreed',
        'compared',
        'fingerprint',
        'steps',
        'meter',
        'verdict',
        'error',
      ]),
    }),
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
      run.meter && fields(run.meter, ['source', 'responses', 'missing', 'input', 'output', 'cached', 'writes', 'usd']),
    review: run.review && fields(run.review, ['verdict', 'note', 'wrong', 'at']),
  }
}

// Pair one human verdict with each judge's latest assessment of each attempt.
// An abstention or an incomplete result is never a negative human label.
export function calibration(attempts) {
  const groups = new Map()
  for (const r of attempts) {
    if (!['pass', 'fail'].includes(r.review?.verdict)) continue
    const v = r.regrade || r.evaluation
    for (const j of v?.judges || []) {
      const key = [j.version, r.version || r.model].join('/')
      const row = groups.get(key) || {
        judge: j.version,
        actor: r.version || r.model,
        self: j.model === r.model,
        match: 0,
        falsePass: 0,
        falseFail: 0,
        unknown: 0,
      }
      groups.set(key, row)
      const badClaim = j.claims?.some((c) => c.verdict === 'fail')
      const fail = j.checks?.some((c) => c.verdict === 'fail') || badClaim
      if (j.error || r.error || !j.checks?.length || (!fail && j.verdict !== 'pass')) row.unknown++
      else if ((r.review.verdict === 'fail') === !!fail) row.match++
      else if (fail) row.falseFail++
      else row.falsePass++
    }
  }
  return [...groups.values()]
}
export function comparisonWarning(attempts) {
  const runs = attempts.filter(r=>r.end&&!unscored(r))
  const gold = runs.filter(r=>r.experiment?.config?.mode==='gold')
  if (runs.length>1 && gold.length) {
    if (runs.length!==gold.length || new Set(gold.map(r=>r.experiment.rubric)).size>1)
      return 'Different gold rubrics or starting records. Compare manually.'
    if (gold.some(r=>!r.experiment.rubric || r.experiment.integrity!=='verified'))
      return 'Episode integrity is unverified. Check each restore.'
  }
  const checked = runs.map((r) => r.regrade || r.evaluation)
  if (checked.length < 2 || !checked.some((v) => v?.plan)) return ''
  if (new Set(checked.map((v) => v?.plan?.id)).size > 1)
    return 'Different or missing rubrics. Regrade before comparing.'
  if (new Set(checked.map((v) => v.policy)).size > 1)
    return 'Different scoring policies. Regrade before comparing.'
  const voters = (v) =>
    v.judges
      .filter((j) => !j.error)
      .map((j) => j.version)
      .sort()
      .join(',')
  if (new Set(checked.map(voters)).size > 1) return 'Different judges completed these runs. Compare manually.'
  if (
    attempts.some(
      (r) => r.end && !unscored(r) && (!r.reset?.fingerprint || !['unchanged', 'verified'].includes(r.reset.status)),
    )
  )
    return 'A matching, restored starting state has not been verified for every attempt.'
  return ''
}
