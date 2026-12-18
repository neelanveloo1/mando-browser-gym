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
    scope: action.includes('Put_Training_Type') ? 'training' : 'schedules',
    status: 'recorded',
    message: 'The replay includes the restore request. This older recording did not save the verification result.',
    taskSteps,
  }
}
export const sameTask = (a, b) =>
  a.task === b.task &&
  a.tenant === b.tenant &&
  a.reset?.scope === b.reset?.scope &&
  a.reset?.fingerprint === b.reset?.fingerprint
export function workspace(state, known, hash) {
  return known || state.workday === 'Ready' || state.runs.length > 0 || ['#runs', '#new'].includes(hash)
}
export function costsFor(attempts) {
  const measured = attempts.filter(priced)
  return { attempts, api: measured.filter((r) => !isCodex(r)), codex: measured.filter(isCodex) }
}
// Older tabs can save a script's receipts without its summary counters.
export function apiTotals(steps) {
  let calls = 0,
    writes = 0
  for (const step of steps) {
    if (step.type !== 'code') continue
    let receipts
    if (step.apiCalls == null || step.apiWrites == null) {
      try {
        receipts = JSON.parse(step.output).calls
      } catch {}
    }
    calls += step.apiCalls ?? receipts?.length ?? Number(/Query ·/.test(step.action))
    writes += step.apiWrites ?? (Array.isArray(receipts) ? receipts.filter((c) => c?.kind === 'write').length : 0)
  }
  return { calls, writes }
}

export function snapshot(run) {
  const fields = (object, keys) =>
    Object.fromEntries(keys.filter((k) => Object.hasOwn(object, k)).map((k) => [k, object[k]]))
  return {
    ...fields(run, ['id', 'start', 'end', 'model', 'version', 'explore', 'tenant', 'task', 'frame', 'error', 'result']),
    ...(run.reset && {
      reset: fields(run.reset, [
        'scope',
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
