export const isCodex = (r) => r.meter?.source === 'Codex'
export const priced = (r) => r.meter?.responses > r.meter?.missing
export const unscored = (r) => !!(r.end && r.error && !r.steps.length)
export const needsReview = (r) => !!r.end && !unscored(r) && !r.review && Number.isInteger(r.frame)
export const sameTask = (a, b) => a.task === b.task && a.tenant === b.tenant
export function workspace(state, known, hash) {
  return known || state.workday === 'Ready' || state.runs.length > 0 || ['#runs', '#new'].includes(hash)
}
export function costsFor(attempts) {
  const measured = attempts.filter(priced)
  return { attempts, api: measured.filter((r) => !isCodex(r)), codex: measured.filter(isCodex) }
}
// Older tabs may have archived the complete tool output without its call count.
export function apiCalls(step) {
  if (step.type !== 'code') return 0
  if (Number.isInteger(step.apiCalls)) return step.apiCalls
  try {
    const calls = JSON.parse(step.output).calls
    if (Array.isArray(calls)) return calls.length
  } catch {}
  return Number(/Query ·/.test(step.action))
}

export function snapshot(run) {
  const fields = (object, keys) =>
    Object.fromEntries(keys.filter((k) => Object.hasOwn(object, k)).map((k) => [k, object[k]]))
  return {
    ...fields(run, ['id', 'start', 'end', 'model', 'version', 'explore', 'tenant', 'task', 'frame', 'error', 'result']),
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
